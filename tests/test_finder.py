"""A scan from the rules to the saved picks, with a made-up market. Never the network, never Claude."""

from datetime import timedelta
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
from fastapi.testclient import TestClient
from test_ranking import stock

from baskets.advisor import belongs, opinion, rules
from baskets.business.changes import Refused
from baskets.technical import claude, finder, scripts, yahoo
from baskets.technical.config import currencies
from baskets.technical.finder import Finder, Limit, Rules
from baskets.technical.server import make_app
from baskets.technical.store import Asset, Store

INR = currencies()["INR"]
TODAY = INR.today()
GOOD = {"news": [], "for_it": [], "against_it": [], "sources": [], "verdict": "skip", "summary": "Fraud"}


@pytest.fixture
def s(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Store:
    market = {"HELD.NS": stock("HELD.NS", 2), "A.NS": stock("A.NS", 6, roe=30), "B.NS": stock("B.NS", 10)}
    monkeypatch.setattr(yahoo, "screen", lambda *_: (2, ["A.NS", "B.NS"]))
    monkeypatch.setattr(
        yahoo, "candidates", lambda _, wanted, done: [market[x] for x in wanted if x in market]
    )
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
    names = {q.QUESTION.system: q.__name__.split(".")[-1] for q in (belongs, opinion, rules)}
    usual = {"belongs": {"out": []}, "opinion": {**GOOD, "verdict": "fits"}, **by_question}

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


def test_a_pick_that_claude_skips_gives_its_place_to_the_next(
    s: Store, monkeypatch: pytest.MonkeyPatch
) -> None:
    def check(prompt: str) -> dict[str, Any]:
        if prompt.startswith("B.NS"):
            raise RuntimeError("limit reached")
        return GOOD

    asked = answers(monkeypatch, opinion=check)
    s.save_rules(1, {**(s.rules(1) or {}), "stocks": 3})  # COIN and HELD take two: one place
    job, scan = go(s)
    assert job == {"running": False, "step": "", "error": ""}
    by = {x["symbol"]: x for x in scan["stocks"]}
    assert set(by) == {"A.NS", "B.NS", "HELD.NS"} and scan["not_compared"] == ["COIN"]
    assert by["HELD.NS"]["held"] and by["HELD.NS"]["score"] is not None
    assert not by["A.NS"]["picked"] and by["A.NS"]["why_not"] == "Claude: Fraud"
    assert by["A.NS"]["amount"] is None and by["A.NS"]["score"] > by["B.NS"]["score"]
    assert by["B.NS"]["picked"] and by["B.NS"]["amount"] == 1000  # 20% of the 5,000 that the basket is worth
    assert by["B.NS"]["opinion"] is None and by["B.NS"]["opinion_error"] == "limit reached"
    assert (scan["cash"], scan["invested"], scan["checked"]) == (3000, 1000, 1)
    told = [prompt for question, prompt in asked if question == "opinion"]
    assert len(told) == 2 and not any(x in t for t in told for x in ("quantity", "amount", "HELD", '"cash"'))


def test_a_stock_to_wait_for_stays_a_pick_and_questions_are_limited(
    s: Store, monkeypatch: pytest.MonkeyPatch
) -> None:
    answers(monkeypatch, opinion={**GOOD, "verdict": "wait"})
    monkeypatch.setattr(finder, "MOST_CHECKS", 1)
    _, scan = go(s)
    by = {x["symbol"]: x for x in scan["stocks"]}
    assert by["A.NS"]["picked"] and by["A.NS"]["opinion"]["verdict"] == "wait"
    assert by["B.NS"]["picked"] and by["B.NS"]["opinion"] is None


def test_a_market_that_did_not_answer_is_no_result(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(yahoo, "candidates", lambda *_: [])
    job, scan = go(s)
    assert "only 0 of 3" in job["error"] and scan == {}


FROM_BIO = {
    "filters": [
        {"field": "pe", "min": None, "max": 25, "why": "not dear"},
        {"field": "roe", "min": None, "max": None, "why": ""},
    ],
    "sectors": ["Industrials"],
    "industries": ["Auto Parts"],
    "not_covered": ["export orders"],
}


def test_a_scan_starts_from_the_bio_and_what_is_held(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    s.save_rules(1, {"stocks": 2})
    monkeypatch.setattr(finder, "ENOUGH", 1)
    asked = answers(monkeypatch, rules=FROM_BIO)
    _, scan = go(s)
    question, prompt = asked[0]
    assert question == "rules" and "Win export orders" in prompt and "(HELD)" in prompt
    assert not any(x in prompt for x in ("1000", "3000", "5000"))  # names only
    r = scan["rules"]
    assert r["filters"] == [{"field": "pe", "min": None, "max": 25, "why": "not dear"}]
    assert (r["sectors"], r["stocks"], r["not_covered"]) == (["Industrials"], 2, ["export orders"])
    asked.clear()
    go(s)
    assert [q for q, _ in asked if q == "rules"] == []  # the same bio and stocks: the same filters
    s.change(1, "Exporters", "Win defence orders", "", TODAY)
    go(s)
    assert [q for q, _ in asked if q == "rules"] == ["rules"]


def test_filters_that_let_too_few_pass_are_widened(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    s.save_rules(1, {"stocks": 2})
    wrong = {**FROM_BIO, "filters": [{"field": "exports", "min": 1, "max": None, "why": ""}]}
    wide = {**FROM_BIO, "sectors": []}
    said = iter([wrong, FROM_BIO, wide])

    def screen(c: Any, filters: Any, sectors: list[str], industries: list[str]) -> tuple[int, list[str]]:
        yahoo.query(c, filters, sectors, industries)
        return (1, ["A.NS"]) if sectors else (6, ["A.NS", "B.NS"])

    monkeypatch.setattr(yahoo, "screen", screen)
    asked = answers(monkeypatch, rules=lambda _: next(said))
    job, scan = go(s)
    assert job["error"] == "" and scan["rules"]["sectors"] == [] and scan["passed"] == 6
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
    finder.save_rules(s, b, Rules(from_bio=False, sectors=["Energy"], stocks=4))
    assert finder.rules_of(s, 1).sectors == ["Energy"]
    finder.save_rules(s, b, Rules(stocks=6))
    r = finder.rules_of(s, 1)
    assert (r.from_bio, r.sectors, r.stocks, r.made_for) == (True, [], 6, "")
    with pytest.raises(Refused, match="no bio"):
        finder.save_rules(s, {**b, "bio": ""}, Rules())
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
    assert (
        put(rules.QUESTION, {"filters": [], "sectors": [], "industries": [], "not_covered": []}, 0)["sectors"]
        == []
    )


def test_the_pages_routes(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    answers(monkeypatch, opinion=GOOD)
    monkeypatch.setattr(scripts, "run", lambda *_: scripts.Answer({TODAY: 5.0}, {}))
    go(s)
    web = TestClient(
        make_app(s, background=False), base_url="http://127.0.0.1:8770", headers={"X-Baskets": "1"}
    )
    x = web.get("/api/baskets/1/find").json()
    assert x["rules"]["stocks"] == 10 and x["scan"]["passed"] == 2 and "HELD.NS" in x["added"]
    assert web.post("/api/baskets/1/find/rules", json={"from_bio": False}).status_code == 400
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
