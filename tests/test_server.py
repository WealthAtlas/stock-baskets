from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from baskets.technical import yahoo
from baskets.technical.config import countries
from baskets.technical.server import make_app
from baskets.technical.store import Store

TODAY = countries()["in"].today()
YESTERDAY = TODAY - timedelta(days=1)
HEAD = {"X-Baskets": "1"}
ATLAS = "https://wealthatlas.github.io"


@pytest.fixture
def web(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    known = {"ABC.NS": "INR", "XYZ.NS": "INR", "USD.NS": "USD"}

    def lookup(symbol: str) -> yahoo.Company | None:
        return yahoo.Company(symbol, "A Ltd", known[symbol], "Energy") if symbol in known else None

    def prices(needed: dict[str, Any]) -> dict[str, Any]:
        good = yahoo.Prices({YESTERDAY: 100, TODAY: 110}, {})
        return {s: LookupError("no closes") if s == "XYZ.NS" else good for s in needed}

    monkeypatch.setattr(yahoo, "lookup", lookup)
    monkeypatch.setattr(yahoo, "prices", prices)
    web = TestClient(
        make_app(Store(tmp_path), background=False), base_url="http://127.0.0.1:8770", headers=HEAD
    )
    assert web.post(
        "/api/baskets", json={"name": "Exporters", "country": "in", "goal": "Exports"}
    ).json() == {"id": 1}
    return web


def buy(web: TestClient, symbol: str = "abc", **more: Any) -> Any:
    x = {
        "kind": "buy",
        "day": str(YESTERDAY),
        "symbol": symbol,
        "quantity": 10,
        "price": 99,
        "fees": 10,
        **more,
    }
    return web.post("/api/baskets/1/trades", json=x)


def test_from_a_buy_to_the_unit_price(web: TestClient) -> None:
    assert web.get("/api/baskets/1/unit-price").status_code == 503
    assert buy(web, plan={"reason": "Orders doubled", "sell_below": 80}).status_code == 200
    b = web.get("/api/baskets/1").json()
    (s,) = b["stocks"]
    assert (s["symbol"], s["cost"], s["value"], s["reason"], s["sell_below"]) == (
        "ABC.NS",
        1000,
        1100,
        "Orders doubled",
        80,
    )
    assert b["growth"] == pytest.approx(10) and b["index_growth"] == pytest.approx(10)
    assert [r.get("kind", r["type"]) for r in b["changelog"]].count("money_in") == 1
    r = web.get("/api/baskets/1/unit-price", headers={"Origin": ATLAS})
    assert r.json() == {"price": pytest.approx(110), "currency": "INR", "as_of": str(TODAY)}
    assert r.headers["access-control-allow-origin"] == ATLAS


def test_fees_make_a_buy_dearer_and_a_sale_smaller(web: TestClient) -> None:
    buy(web)
    x = {"kind": "sell", "day": str(TODAY), "symbol": "ABC", "quantity": 10, "price": 110, "fees": 10}
    assert web.post("/api/baskets/1/trades", json=x).status_code == 200
    assert web.get("/api/baskets/1").json()["cash"]["value"] == 1090


def test_a_stock_without_prices_is_unknown(web: TestClient) -> None:
    assert buy(web, "XYZ").status_code == 200
    b = web.get("/api/baskets/1").json()
    assert b["value"] is None and b["growth"] is None and b["stocks"][0]["value"] is None
    assert web.get("/api/baskets/1/unit-price").status_code == 503


def test_a_stock_that_does_not_fit_is_refused(web: TestClient) -> None:
    assert (buy(web, "NOPE").status_code, buy(web, "USD").status_code) == (404, 400)
    r = buy(web, day=str(TODAY + timedelta(days=2)))
    assert r.status_code == 400 and "in the future" in r.json()["detail"]
    assert web.get("/api/baskets/1").json()["changelog"][0]["type"] == "goal"


def test_other_web_pages_get_only_the_unit_price(web: TestClient) -> None:
    buy(web)
    assert "access-control-allow-origin" not in web.get("/api/baskets", headers={"Origin": ATLAS}).headers
    evil = web.get("/api/baskets/1/unit-price", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in evil.headers
    assert web.get("/api/baskets", headers={"Host": "evil.example"}).status_code == 403
    assert web.delete("/api/baskets/1/events/1", headers={"X-Baskets": ""}).status_code == 403


def test_symbols_as_yahoo_writes_them() -> None:
    india, us = countries()["in"], countries()["us"]
    assert [india.symbol(x) for x in (" reliance", "RELIANCE.NS", "ABC.BO")] == [
        "RELIANCE.NS",
        "RELIANCE.NS",
        "ABC.BO",
    ]
    assert us.symbol("brk.b") == "BRK-B"
