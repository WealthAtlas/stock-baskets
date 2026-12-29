import asyncio
import json
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from baskets.technical import claude, scripts, tools, yahoo
from baskets.technical.config import currencies
from baskets.technical.scripts import Answer, ScriptError
from baskets.technical.server import make_app
from baskets.technical.store import Store

TODAY = currencies()["INR"].today()
YESTERDAY = TODAY - timedelta(days=1)
HEAD = {"X-Baskets": "1"}
ATLAS = "https://wealthatlas.github.io"


@pytest.fixture
def web(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    def run(script: str, since: date, until: date, currency: str) -> Answer:
        if script == "bad":
            raise ScriptError("source is down")
        return Answer({YESTERDAY: 100, TODAY: 110}, {}, "A Ltd", currency)

    monkeypatch.setattr(scripts, "run", run)
    web = TestClient(
        make_app(Store(tmp_path), background=False), base_url="http://127.0.0.1:8770", headers=HEAD
    )
    new = {"name": "Exporters", "currency": "INR", "bio": "Exports"}
    assert web.post("/api/baskets", json=new).json() == {"id": 1}
    return web


def add(web: TestClient, symbol: str = "abc", script: str = "good", **more: Any) -> Any:
    return web.post("/api/baskets/1/assets", json={"symbol": symbol, "script": script, **more})


def trade(web: TestClient, **more: Any) -> Any:
    x = {
        "kind": "buy",
        "day": str(YESTERDAY),
        "symbol": "ABC",
        "quantity": 10,
        "price": 99,
        "fees": 10,
        **more,
    }
    return web.post("/api/baskets/1/trades", json=x)


def test_from_capital_to_the_unit_price(web: TestClient) -> None:
    assert web.get("/api/baskets/1/unit-price").status_code == 503
    assert add(web).json() == {"symbol": "ABC", "prices_error": ""}
    r = trade(web)
    assert (r.status_code, r.json()["missing"]) == (409, 1000)
    money = {"kind": "money_in", "day": str(YESTERDAY), "amount": 2000}
    assert web.post("/api/baskets/1/money", json=money).status_code == 200
    assert trade(web).status_code == 200
    b = web.get("/api/baskets/1").json()
    (a,) = b["assets"]
    assert (a["symbol"], a["cost"], a["value"], a["price"]) == (
        "ABC",
        1000,
        1100,
        110,
    )
    assert (b["capital"], b["cash"], b["value"]) == (2000, 1000, 2100)
    assert b["growth"] == pytest.approx(5) and b["indexes"][0]["growth"] == pytest.approx(10)
    assert b["contributions"] == [
        {"name": "A Ltd", "symbol": "ABC", "gain": 100, "points": pytest.approx(5), "held": True}
    ]
    r = web.get("/api/baskets/1/unit-price", headers={"Origin": ATLAS})
    assert r.json() == {"price": pytest.approx(105), "currency": "INR", "as_of": str(TODAY)}
    assert r.headers["access-control-allow-origin"] == ATLAS


def test_the_missing_capital_is_added_when_the_user_says_so(web: TestClient) -> None:
    add(web)
    assert trade(web, add_capital=True).status_code == 200
    b = web.get("/api/baskets/1").json()
    assert (b["capital"], b["cash"]) == (1000, 0)


def test_fees_make_a_buy_dearer_and_a_sale_smaller(web: TestClient) -> None:
    add(web)
    trade(web, add_capital=True)
    assert trade(web, kind="sell", day=str(TODAY), price=110).status_code == 200
    b = web.get("/api/baskets/1").json()
    assert b["cash"] == 1090 and b["assets"] == [] and b["others"][0]["sold"]
    assert b["contributions"][0]["gain"] == 90 and not b["contributions"][0]["held"]


def test_an_asset_without_prices_is_unknown_until_they_are_uploaded(web: TestClient) -> None:
    assert add(web, script="bad").json()["prices_error"] == "source is down"
    trade(web, add_capital=True)
    b = web.get("/api/baskets/1").json()
    assert b["value"] is None and b["growth"] is None and b["assets"][0]["value"] is None
    assert b["assets"][0]["prices_error"] == "source is down"
    assert web.get("/api/baskets/1/unit-price").status_code == 503
    text = f"{YESTERDAY}, 100\n{TODAY}, 120"
    assert web.post("/api/baskets/1/assets/ABC/prices", json={"text": text}).json() == {"days": 2}
    assert web.get("/api/baskets/1").json()["value"] == 1200


def test_a_split_by_hand(web: TestClient) -> None:
    add(web)
    trade(web, add_capital=True)
    split = {"kind": "split", "day": str(TODAY), "symbol": "ABC", "ratio": 2}
    assert web.post("/api/baskets/1/money", json=split).status_code == 200
    b = web.get("/api/baskets/1").json()
    assert (b["assets"][0]["quantity"], b["assets"][0]["value"]) == (20, 2200)
    assert b["changelog"][0]["kind"] == "split" and not b["changelog"][0]["by_script"]


def test_other_web_pages_get_only_the_unit_price(web: TestClient) -> None:
    add(web)
    trade(web, add_capital=True)
    assert "access-control-allow-origin" not in web.get("/api/baskets", headers={"Origin": ATLAS}).headers
    evil = web.get("/api/baskets/1/unit-price", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in evil.headers
    assert web.get("/api/baskets", headers={"Host": "evil.example"}).status_code == 403
    assert web.delete("/api/baskets/1/events/1", headers={"X-Baskets": ""}).status_code == 403


def test_claudes_tools_against_the_app(web: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    def request(method: str, url: str, **k: Any) -> httpx.Response:
        k.pop("timeout")
        return web.request(method, url, **k)

    monkeypatch.setattr(tools.httpx, "request", request)

    def use(tool: str, **x: Any) -> Any:
        r: Any = asyncio.run(tools.server.call_tool(tool, x))
        return json.loads(r.content[0].text)

    use("add_asset", basket_id=1, symbol="ABC", script="good")
    buy = {
        "basket_id": 1,
        "kind": "buy",
        "day": str(YESTERDAY),
        "symbol": "ABC",
        "quantity": 10,
        "price": 100,
    }
    with pytest.raises(Exception, match="Missing: 1000.0. Nothing is saved"):
        use("record_trade", **buy, why="cheap")
    use("record_money", basket_id=1, kind="capital_added", day=str(YESTERDAY), amount=1000)
    use("record_trade", **buy, why="cheap")
    use("edit_asset", basket_id=1, symbol="ABC", changes={"name": "B Ltd"})
    b = use("get_basket", basket_id=1)
    assert b["growth"] == pytest.approx(10) and "chart" not in b
    a = b["assets"][0]
    assert (a["name"], a["kind"]) == ("B Ltd", "Stock")  # only the one was changed
    assert use("get_prices", basket_id=1, symbol="ABC")["script"] == "good"

    listed = {t.name: t for t in asyncio.run(tools.server.list_tools())}
    for name in ("get_basket", "get_scan"):
        assert listed[name].annotations and listed[name].annotations.read_only_hint
    assert not listed["record_trade"].annotations.read_only_hint  # type: ignore[union-attr]


def test_a_buy_adds_its_stock_only_when_it_is_saved(web: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    listed = [{"symbol": "TCS.NS", "name": "Tata Consultancy Services Limited"}]
    monkeypatch.setattr(yahoo, "everything", lambda _: listed)
    tcs = {"symbol": "TCS", "name": "Tata Consultancy Services Limited"}
    assert web.get("/api/stocks", params={"currency": "INR", "q": "consul"}).json() == [
        {**tcs, "currency": "INR", "market": "India, NSE"}
    ]
    assert trade(web, symbol="TCS").status_code == 409
    assert web.get("/api/baskets/1").json()["others"] == []
    assert trade(web, symbol="TCS", add_capital=True).status_code == 200
    assert trade(web, symbol="TCS.NS", add_capital=True).status_code == 200  # the same stock
    (a,) = web.get("/api/baskets/1").json()["assets"]
    assert (a["symbol"], a["name"], a["quantity"]) == ("TCS", tcs["name"], 20) and "'TCS.NS'" in a["script"]
    assert web.post("/api/baskets/1/assets", json={"symbol": "tcs.ns"}).status_code == 400


def test_settings_are_kept_and_used(web: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    now = web.get("/api/settings").json()["settings"]
    assert set(now) == {"command", "model", "effort"}
    new = {"command": "~/bin/claude-x --provider y", "model": "claude-sonnet-5-6", "effort": "low"}
    assert web.post("/api/settings", json=new).status_code == 200
    assert web.get("/api/settings").json()["settings"] == new
    asked: list[Any] = []

    def ask(*x: Any) -> tuple[dict[str, Any], int]:
        asked.append(x[-3:])
        return {}, 0

    monkeypatch.setattr(claude, "ask", ask)
    assert web.post("/api/settings/try-claude", json={}).status_code == 200
    assert asked == [tuple(new.values())]
    for wrong in (
        {"model": "--dangerous"},
        {"effort": "huge"},
        {"command": "rm"},
        {"command": "sh -c claude"},
        {"command": "claude '"},
        {"command": " "},
    ):
        assert web.post("/api/settings", json={**new, **wrong}).status_code == 422


def test_another_index_brings_its_own_history(web: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    trade(web, add_capital=True)

    def run(script: str, since: date, until: date, currency: str) -> Answer:
        return Answer({YESTERDAY: 100, TODAY: 150 if "^CNXAUTO" in script else 110}, {}, "", currency)

    monkeypatch.setattr(scripts, "run", run)

    def choose(symbol: str) -> tuple[str, float]:
        r = web.post("/api/baskets/1", json={"name": "Exporters", "bio": "Exports", "indexes": [symbol]})
        assert r.status_code == 200
        b = web.get("/api/baskets/1").json()
        (i,) = b["indexes"]
        assert b["chart"][-1]["indexes"] == {symbol: pytest.approx(100 + i["growth"])}
        return i["name"], round(i["growth"], 6)

    assert choose("^CNXAUTO") == ("Nifty Auto", 50)
    assert choose("^CRSLDX") == ("Nifty 500", 10)  # nothing of the other one is left in it


def test_a_deleted_basket_is_gone_and_the_others_stay(web: TestClient) -> None:
    trade(web, add_capital=True)  # the capital is linked to the buy
    web.post("/api/baskets/1/find/rules", json={"from_bio": False, "sectors": ["Energy"]})
    other = web.post("/api/baskets", json={"name": "B", "currency": "INR"}).json()["id"]
    web.post(f"/api/baskets/{other}/assets", json={"symbol": "ABC", "script": "good"})
    assert web.delete("/api/baskets/1").status_code == 200
    assert web.get("/api/baskets/1").status_code == 404 and web.delete("/api/baskets/1").status_code == 404
    assert [b["name"] for b in web.get("/api/baskets").json()] == ["B"]
    assert web.get(f"/api/baskets/{other}").json()["others"][0]["price"] == 110
    assert web.post("/api/baskets", json={"name": "C", "currency": "INR"}).json()["id"] == other + 1


def test_a_stock_and_its_basket_over_time(web: TestClient) -> None:
    trade(web, add_capital=True)  # 10 for 99 each and 10 in fees, worth 110 each today
    [b] = web.get("/api/dashboard").json()
    assert (b["value"], b["gain"], b["chart"][-1]["basket"]) == (1100, 100, pytest.approx(b["unit_price"]))
    last = web.get("/api/baskets/1/assets/ABC/chart").json()[-1]
    assert (last["price"], last["cost"], last["value"]) == (110, 1000, 1100)


def test_a_basket_in_pounds_buys_in_the_markets_it_chose(web: TestClient) -> None:
    i = web.post("/api/baskets", json={"name": "ISA", "currency": "GBP", "bio": "x"}).json()["id"]
    b = web.get(f"/api/baskets/{i}").json()
    assert (b["markets"], [i["symbol"] for i in b["indexes"]]) == (["GBP", "USD", "EUR"], ["VWRP.L"])
    buy = {"kind": "buy", "day": str(YESTERDAY), "symbol": "asme.de", "quantity": 2, "add_capital": True}
    path = f"/api/baskets/{i}/trades"
    assert web.post(path, json=buy).status_code == 400  # neither a price nor a total
    assert web.post(path, json={**buy, "total": 150, "price": 75}).status_code == 400
    assert web.post(path, json={**buy, "total": 150}).status_code == 200
    (a,) = web.get(f"/api/baskets/{i}").json()["assets"]
    assert (a["symbol"], a["currency"], a["cost"]) == ("ASME.DE", "EUR", 150)
    assert "'ASME.DE'" in a["script"] and "const TO = 'GBP'" in a["script"]
    sale = {"kind": "sell", "day": str(YESTERDAY), "symbol": "ASME.DE", "quantity": 1, "total": 80}
    assert web.post(path, json=sale).status_code == 200
    assert web.get(f"/api/baskets/{i}").json()["cash"] == 80

    edit = {"name": "ISA", "bio": "x"}
    assert web.post(f"/api/baskets/{i}", json={**edit, "markets": ["USD"]}).status_code == 200
    r = web.post(path, json={**buy, "symbol": "VOD", "total": 150})
    assert r.status_code == 400 and "UK, London" in r.json()["detail"]
    assert web.post(path, json={**buy, "total": 150}).status_code == 200  # it is in the basket already
    assert web.post(f"/api/baskets/{i}/find/scan").status_code == 400  # scans know only London
    assert web.post(f"/api/baskets/{i}", json={**edit, "markets": ["JPY"]}).status_code == 400
    assert web.get(f"/api/baskets/{i}").json()["markets"] == ["USD"]


def test_any_stock_can_be_the_index_when_it_has_prices(
    web: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    trade(web, add_capital=True)
    edit = {"name": "Exporters", "bio": "Exports"}
    assert web.post("/api/baskets/1", json={**edit, "indexes": ["aapl.us"]}).status_code == 200
    (i,) = web.get("/api/baskets/1").json()["indexes"]
    assert (i["symbol"], i["name"], i["growth"]) == ("AAPL", "A Ltd", pytest.approx(10))

    def down(*_: object) -> Answer:
        raise ScriptError("Yahoo doesn't know it")

    monkeypatch.setattr(scripts, "run", down)
    assert web.post("/api/baskets/1", json={**edit, "indexes": ["AAPL", "nonsense"]}).status_code == 400
    assert web.post("/api/baskets/1", json={**edit, "indexes": ["AAPL"]}).status_code == 200  # it stays
    assert web.post("/api/baskets/1", json=edit).status_code == 200  # not given: they stay
    assert [i["symbol"] for i in web.get("/api/baskets/1").json()["indexes"]] == ["AAPL"]


def test_a_basket_is_compared_with_several_or_none(web: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    def run(script: str, since: date, until: date, currency: str) -> Answer:
        if "^NSEI" in script:
            raise ScriptError("source is down")
        return Answer({YESTERDAY: 100, TODAY: 150 if "^CNXAUTO" in script else 110}, {}, "A Ltd", currency)

    trade(web, add_capital=True)
    monkeypatch.setattr(scripts, "run", run)
    edit = {"name": "Exporters", "bio": "Exports"}

    def compare(*symbols: str) -> Any:
        r = web.post("/api/baskets/1", json={**edit, "indexes": symbols})
        return r.status_code, web.get("/api/baskets/1").json()

    status, b = compare("^CNXAUTO", "^NSEI", "aapl.us", "AAPL.US")  # one given twice counts once
    assert status == 200
    assert [(i["symbol"], i["growth"], i["error"]) for i in b["indexes"]] == [
        ("^CNXAUTO", pytest.approx(50), ""),
        ("^NSEI", None, "source is down"),  # unknown, and the others are not touched by it
        ("AAPL", pytest.approx(10), ""),
    ]
    assert b["chart"][-1]["indexes"] == {
        "^CNXAUTO": pytest.approx(150),
        "^NSEI": None,
        "AAPL": pytest.approx(110),
    }
    status, same = compare("^CNXAUTO", "A1", "A2", "A3", "A4", "A5")
    assert status == 400 and same["indexes"] == b["indexes"]
    growth = b["growth"]
    status, b = compare()
    assert (status, b["indexes"], b["growth"], b["chart"][-1]["indexes"]) == (200, [], growth, {})
    assert len(b["chart"]) == 2
    i = web.post("/api/baskets", json={"name": "B", "currency": "INR", "indexes": []}).json()["id"]
    assert web.get(f"/api/baskets/{i}").json()["indexes"] == []
