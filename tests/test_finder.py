"""A scan from the rules to the saved picks, with a made-up market. Never the network, never Claude."""

from datetime import timedelta
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
from fastapi.testclient import TestClient
from test_ranking import stock

from baskets.advisor import belongs, comparison, holding, opinion, rules
from baskets.business.changes import Refused
from baskets.technical import claude, finder, scripts, yahoo
from baskets.technical.config import currencies
from baskets.technical.finder import Finder, Limit, Rules
from baskets.technical.server import make_app
from baskets.technical.store import Asset, Store

INR = currencies()["INR"]
TODAY = INR.today()
STANDS = {"news": [], "sources": [], "verdict": "stands", "summary": "Fine"}
COMPARED: dict[str, Any] = {
    "strongest": [],
    "weaker": [],
    "overlaps": [],
    "disagrees": [],
    "summary": "All alike",
}
GOOD = {"news": [], "for_it": [], "against_it": [], "sources": [], "verdict": "skip", "summary": "Fraud"}


@pytest.fixture
def s(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Store:
    market = {"HELD.NS": stock("HELD.NS", 2), "A.NS": stock("A.NS", 6, roe=30), "B.NS": stock("B.NS", 10)}
    monkeypatch.setattr(yahoo, "screen", lambda *_: (2, ["A.NS", "B.NS"]))
    monkeypatch.setattr(
        yahoo, "candidates", lambda _, wanted, done: [market[x] for x in wanted if x in market]
    )
    monkeypatch.setattr(yahoo, "index_closes", lambda symbols: {})
    s = Store(tmp_path)
    s.create("Exporters", "INR", "Win export orders", TODAY)
    s.add_asset(1, Asset("HELD"), TODAY)
    s.add_asset(1, Asset("COIN", kind="Gold"), TODAY)
    s.record(1, "money_in", TODAY, 5000, TODAY)
    s.record_buy(1, TODAY, "HELD", 10, 1000, "", TODAY)
    s.record_buy(1, TODAY, "COIN", 1, 1000, "", TODAY)
    s.upload(1, "HELD", {TODAY: 100}, TODAY)
    s.upload(1, "COIN", {TODAY: 1000}, TODAY)
    s.save_rules(1, Rules(from_bio=False, filters=[Limit(field="pe", max=30)]).model_dump())
    return s


def answers(monkeypatch: pytest.MonkeyPatch, **by_question: Any) -> list[tuple[str, str]]:
    """What Claude says to each question: an answer, or a function of the prompt. Returns what it was asked."""
    asked: list[tuple[str, str]] = []
    names = {
        q.QUESTION.system: q.__name__.split(".")[-1] for q in (belongs, comparison, holding, opinion, rules)
    }
    usual = {
        "belongs": {"out": []},
        "opinion": {**GOOD, "verdict": "fits"},
        "holding": STANDS,
        "comparison": COMPARED,
    }
    usual |= by_question

    def ask(prompt: str, system: str, *_: Any) -> tuple[dict[str, Any], int]:
        asked.append((names[system], prompt))
        x = usual[names[system]]
        return (x(prompt) if callable(x) else x), 1

    monkeypatch.setattr(claude, "ask", ask)
    return asked


def go(s: Store) -> tuple[dict[str, Any], dict[str, Any]]:
    f, b = Finder(s), s.basket(1)
    assert b
    f._run(b, Rules(**(s.rules(1) or {})))
    return f.jobs[1], s.last_scan(1) or {}


def test_a_scan_makes_a_plan_and_a_skipped_stock_is_not_in_it(
    s: Store, monkeypatch: pytest.MonkeyPatch
) -> None:
    def check(prompt: str) -> dict[str, Any]:
        if prompt.startswith("B.NS"):
            raise RuntimeError("limit reached")
        return GOOD

    asked = answers(monkeypatch, opinion=check)
    s.save_rules(1, {**(s.rules(1) or {}), "stocks": 3})  # COIN and HELD take two: one place
    s.record_buy(1, TODAY, "HELD", 1, 100, "New orders", TODAY)
    job, scan = go(s)
    assert job == {"running": False, "step": "", "error": ""}
    by, plan = ({x["symbol"]: x for x in scan[k]} for k in ("stocks", "plan"))
    assert set(by) == {"A.NS", "B.NS", "HELD.NS"} and scan["not_compared"] == ["COIN"]
    assert by["HELD.NS"]["held"] and by["HELD.NS"]["score"] is not None
    assert by["A.NS"]["why_not"] == "Claude: Fraud" and by["A.NS"]["score"] > by["B.NS"]["score"]
    assert set(plan) == {"HELD.NS", "COIN.NS", "B.NS"}  # no second round: what is left of the shortlist
    assert plan["B.NS"]["verdict"] == "buy" and plan["B.NS"]["amount"] <= 1000  # 20% of 5,000
    assert plan["B.NS"]["opinion"] is None and plan["B.NS"]["opinion_error"] == "limit reached"
    assert (plan["COIN.NS"]["verdict"], plan["COIN.NS"]["held_as"]) == ("look", "COIN")
    assert "Not scored" in plan["COIN.NS"]["reason"]
    assert scan["cash"] == 2900 and scan["comparison"]["summary"] == "All alike"
    # nothing but names, scores and the user's own reason reaches Claude
    assert [p for q, p in asked if q == "holding" and p.startswith("HELD.NS") and "New orders" in p]
    assert not any(x in p for _, p in asked for x in ("quantity", "amount", "share_now", '"cash"', "2900"))


def test_a_stock_not_bought_yet_is_checked_and_can_be_picked(
    s: Store, monkeypatch: pytest.MonkeyPatch
) -> None:
    s.add_asset(1, Asset("B"), TODAY)
    monkeypatch.setattr(yahoo, "screen", lambda *_: (1, ["A.NS"]))
    asked = answers(monkeypatch)
    _, scan = go(s)
    by = {x["symbol"]: x for x in scan["stocks"]}
    assert by["B.NS"]["own"] and by["B.NS"]["angles"] == [] and by["A.NS"]["angles"] == ["Your filters"]
    assert any(q == "opinion" and p.startswith("B.NS") for q, p in asked)
    assert {x["symbol"] for x in scan["plan"] if x["verdict"] == "buy"} == {"A.NS", "B.NS"}


def test_a_failed_comparison_leaves_the_plan(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    def fails(_: str) -> dict[str, Any]:
        raise RuntimeError("limit reached")

    answers(monkeypatch, comparison=fails)
    job, scan = go(s)
    assert job["error"] == "" and scan["plan"]
    assert (scan["comparison"], scan["comparison_error"]) == (None, "limit reached")
    named = [{"symbol": x, "why": ""} for x in ("A.NS", "MADEUP")]
    weaker = [{"held": "HELD.NS", "new": "MADEUP", "why": ""}]
    answers(monkeypatch, comparison={**COMPARED, "strongest": named, "weaker": weaker})
    said = go(s)[1]["comparison"]
    assert (said["strongest"], said["weaker"]) == (named[:1], [])


def test_each_search_gets_an_equal_part() -> None:
    many = [f"A{i}" for i in range(9)]
    assert finder.share_out([many, ["B0", "A0", "B1"]], 6) == ["A0", "B0", "A1", "B1", "A2", "A3"]
    assert finder.share_out([["A"], ["A"]], 6) == ["A"] and finder.share_out([], 6) == []


def test_a_market_that_did_not_answer_is_no_result(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(yahoo, "candidates", lambda *_: [])
    job, scan = go(s)
    assert "only 0 of 3" in job["error"] and scan == {}


SEARCH = {
    "name": "cheap",
    "why": "undervalued",
    "filters": [
        {"field": "pe", "min": None, "max": 25, "why": "not dear"},
        {"field": "roe", "min": None, "max": None, "why": ""},
    ],
    "sectors": ["Industrials"],
    "industries": ["Auto Parts"],
}
FROM_BIO = {"angles": [SEARCH], "not_covered": ["export orders"]}


def test_a_scan_starts_from_the_bio_and_what_is_held(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    s.save_rules(1, {"stocks": 2})
    monkeypatch.setattr(finder, "ENOUGH", 1)
    asked = answers(monkeypatch, rules=FROM_BIO)
    _, scan = go(s)
    question, prompt = asked[0]
    assert question == "rules" and "Win export orders" in prompt and "(HELD)" in prompt
    assert not any(x in prompt for x in ("1000", "3000", "5000"))  # names only
    r, (a,) = scan["rules"], scan["rules"]["angles"]
    assert a["name"] == "cheap" and a["filters"] == [
        {"field": "pe", "min": None, "max": 25, "why": "not dear"}
    ]
    assert (a["sectors"], r["stocks"], r["not_covered"]) == (["Industrials"], 2, ["export orders"])
    asked.clear()
    go(s)
    assert [q for q, _ in asked if q == "rules"] == []  # the same bio and stocks: the same filters
    s.change(1, "Exporters", "Win defence orders", "", TODAY)
    go(s)
    assert [q for q, _ in asked if q == "rules"] == ["rules"]


def test_filters_that_let_too_few_pass_are_widened(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    s.save_rules(1, {"stocks": 2})
    monkeypatch.setattr(finder, "ENOUGH", 1)
    wrong = {**SEARCH, "name": "wrong", "filters": [{"field": "exports", "min": 1, "max": None, "why": ""}]}
    wide = {**FROM_BIO, "angles": [{**SEARCH, "sectors": []}, wrong]}
    said = iter([{**FROM_BIO, "angles": [wrong]}, FROM_BIO, wide])

    def screen(c: Any, filters: Any, sectors: list[str], industries: list[str]) -> tuple[int, list[str]]:
        yahoo.query(c, filters, sectors, industries)
        return (1, ["A.NS"]) if sectors else (6, ["A.NS", "B.NS"])

    monkeypatch.setattr(yahoo, "screen", screen)
    asked = answers(monkeypatch, rules=lambda _: next(said))
    job, scan = go(s)
    assert job["error"] == ""
    assert [(a["name"], a["sectors"], a["passed"]) for a in scan["angles"]] == [
        ("cheap", [], 6)
    ]  # wrong is left out
    third = [p for q, p in asked if q == "rules"][2]
    assert "No such filter: exports" in third and "only 1 companies pass" in third


def test_what_the_bio_does_not_ask_for_is_not_picked(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    out = [{"symbol": "A.NS", "why": "a bank"}, {"symbol": "HELD.NS", "why": "x"}, {"symbol": "?", "why": ""}]
    asked = answers(monkeypatch, belongs={"out": out})
    _, scan = go(s)
    by = {x["symbol"]: x for x in scan["stocks"]}
    assert by["A.NS"]["why_not"] == "Not for this basket: a bank" and by["B.NS"]["picked"]
    assert by["HELD.NS"]["why_not"] == "Held"
    assert not any(q == "opinion" and p.startswith("A.NS") for q, p in asked)  # not asked for nothing

    def fails(prompt: str) -> dict[str, Any]:
        if '"B.NS"' in prompt:
            raise RuntimeError("limit reached")
        return {"out": out}

    monkeypatch.setattr(finder, "TOGETHER", 1)
    answers(monkeypatch, belongs=fails)
    _, scan = go(s)  # what the other question found is kept
    assert scan["bio_error"] == "limit reached"
    assert [x["symbol"] for x in scan["stocks"] if x["picked"]] == ["B.NS"]


def test_the_users_own_filters_stay_until_the_bio_is_used_again(s: Store) -> None:
    b = s.basket(1)
    assert b
    assert (
        finder.rules_of(s, 1).angles[0].filters[0].field == "pe"
    )  # saved before there were several searches
    finder.save_rules(s, b, Rules(from_bio=False, sectors=["Energy"], stocks=4, min_cash=10))  # type: ignore[call-arg]
    finder.save_rules(s, b, Rules(max_sector=50))
    r = finder.rules_of(s, 1)
    assert (r.angles[0].sectors, r.stocks, r.max_sector, r.min_cash) == (
        ["Energy"],
        4,
        50,
        10,
    )  # the rest stays
    finder.save_rules(s, b, Rules(from_bio=True, stocks=6))
    r = finder.rules_of(s, 1)
    assert (r.from_bio, r.angles, r.stocks, r.made_for) == (True, [], 6, "")
    with pytest.raises(Refused, match="no bio"):
        finder.save_rules(s, {**b, "bio": ""}, Rules(from_bio=True))
    with pytest.raises(Refused, match="Add a filter"):
        finder.save_rules(s, b, Rules(from_bio=False))


def test_an_unusable_answer_is_refused() -> None:
    def put(q: Any, answer: dict[str, Any], searches: int = 1) -> Any:
        return q.put(lambda *_: (answer, searches), "x")

    assert put(opinion.QUESTION, GOOD)["verdict"] == "skip"
    for answer, searches in (
        ({**GOOD, "verdict": "buy more"}, 1),
        ({**GOOD, "news": "none"}, 1),
        (GOOD, 0),
        ({}, 1),
    ):
        with pytest.raises(RuntimeError):
            put(opinion.QUESTION, answer, searches)
    assert put(rules.QUESTION, {"angles": [], "not_covered": []}, 0)["angles"] == []


def test_the_pages_routes(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    answers(monkeypatch, opinion=GOOD)
    monkeypatch.setattr(scripts, "run", lambda *_: scripts.Answer({TODAY: 5.0}, {}))
    go(s)
    web = TestClient(
        make_app(s, background=False), base_url="http://127.0.0.1:8770", headers={"X-Baskets": "1"}
    )
    x = web.get("/api/baskets/1/find").json()
    assert x["rules"]["stocks"] == 10 and "HELD.NS" in x["added"] and not x["stale"]
    s.record(1, "money_in", TODAY, 10, TODAY)
    assert web.get("/api/baskets/1/find").json()["stale"]
    assert web.post("/api/baskets/1/find/rules", json={"from_bio": False, "sectors": []}).status_code == 400
    assert (
        web.post(
            "/api/baskets/1/find/rules", json={"from_bio": False, "filters": [{"field": "nope", "min": 1}]}
        ).status_code
        == 400
    )
    assert web.post("/api/baskets/1/find/add/ZZZ.NS").status_code == 404
    assert web.post("/api/baskets/1/find/add/A.NS").json() == {"symbol": "A", "prices_error": ""}
    assert "'A.NS'" in s.assets(1)["A"].script
    assert "A.NS" in web.get("/api/baskets/1/find").json()["added"]


def test_yahoos_table_in_pence() -> None:
    days = pd.to_datetime([TODAY - timedelta(days=1), TODAY])
    table = pd.concat(
        {
            "Close": pd.DataFrame({"A.L": [200.0, None]}, days),
            "Volume": pd.DataFrame({"A.L": [10.0, None]}, days),
        },
        axis=1,
    )
    assert yahoo.history(table, "A.L", True) == ({TODAY - timedelta(days=1): 200}, 20)
    assert yahoo.history(table, "B.L", True) == ({}, None)
