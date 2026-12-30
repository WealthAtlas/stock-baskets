"""A scan from the rules to the saved picks, with a made-up market. Never the network, never Claude."""

import json
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
from fastapi.testclient import TestClient
from test_ranking import stock

from baskets.advisor import belongs, comparison, holding, opinion, rules, strategy
from baskets.business.case import Case
from baskets.business.changes import Refused
from baskets.technical import claude, finder, scripts, today, yahoo
from baskets.technical.config import currencies
from baskets.technical.finder import Finder, Limit, Rules
from baskets.technical.server import make_app
from baskets.technical.store import Asset, Store

INR = currencies()["INR"]
TODAY = INR.today()
SOON = str(TODAY + timedelta(days=40))
LEVELS: dict[str, Any] = {
    "buy_at": None,
    "sell_below": 8,
    "sell_above": None,
    "review": SOON,
    "wrong_if": "It loses orders",
    "levels_why": "The low of the year",
}
STANDS: dict[str, Any] = {"news": [], "sources": [], "verdict": "stands", "summary": "Fine", **LEVELS}
GOOD: dict[str, Any] = {
    "news": [],
    "for_it": [],
    "price_view": "fair",
    "against_it": [],
    "sources": [],
    "verdict": "skip",
    "summary": "Fraud",
    **LEVELS,
}


def shares(**of: float) -> Any:
    """Claude's comparison: 10% for each that it was given, or what `of` says."""

    def answer(prompt: str) -> dict[str, Any]:
        told = [json.loads(x) for x in prompt.splitlines() if x.startswith('{"symbol"')]
        rows = [{"symbol": x["symbol"], "share": of.get(x["symbol"][:-3], 10), "why": "Good"} for x in told]
        return {"summary": "All alike", "overlaps": [], "weaker": [], "shares": rows}

    return answer


@pytest.fixture
def s(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Store:
    market = {"HELD.NS": stock("HELD.NS", 2), "A.NS": stock("A.NS", 6, roe=30), "B.NS": stock("B.NS", 10)}
    monkeypatch.setattr(yahoo, "screen", lambda *_: (2, {"A.NS": "A", "B.NS": "B"}))
    monkeypatch.setattr(
        yahoo, "candidates", lambda _, wanted, done: [market[x] for x in wanted if x in market]
    )
    monkeypatch.setattr(yahoo, "index_closes", lambda symbols: {})
    monkeypatch.setattr(yahoo, "rate", lambda of, to: 1.0 if of == to else 0.5)
    monkeypatch.setattr(scripts, "run", lambda *_: scripts.Answer({TODAY: 10.0}, {}))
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
        "comparison": shares(),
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
    r = Rules(**(s.rules(1) or {}))
    f.run(b, lambda step: f.scan(b, r, step))
    return f.jobs[1], s.last_scan(1) or {}


def lines(s: Store) -> dict[str, dict[str, Any]]:
    """What to do now, as the page shows it."""
    b = s.basket(1)
    assert b
    return {x["symbol"]: x for x in today.now(s, b, finder.rules_of(s, 1).model_dump())["lines"]}


def test_a_scan_sets_a_case_for_each_and_follows_its_picks(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    def check(prompt: str) -> dict[str, Any]:
        return (
            GOOD if prompt.startswith("A.NS") else {**GOOD, "verdict": "fits", "buy_at": 9, "sell_below": 9.5}
        )

    asked = answers(monkeypatch, opinion=check, comparison=shares(B=12, HELD=25))
    s.save_rules(1, {**(s.rules(1) or {}), "stocks": 3})  # COIN and HELD take two: one place
    s.record_buy(1, TODAY, "HELD", 1, 100, "New orders", TODAY)
    job, scan = go(s)
    assert job == {"running": False, "step": "", "error": ""}
    by = {x["symbol"]: x for x in scan["stocks"]}
    assert set(by) == {"A.NS", "B.NS", "HELD.NS"} and scan["not_compared"] == ["COIN"]
    assert by["A.NS"]["why_not"] == "Claude: Fraud" and by["A.NS"]["score"] > by["B.NS"]["score"]
    assert "A" not in s.assets(1) and by["B.NS"]["picked"]
    case = s.cases(1)["B"]
    assert (case.verdict, case.share, case.buy_at, case.review) == ("fits", 12, 9, TODAY + timedelta(days=40))
    assert case.sell_below is None and "9.5 was not under 9" in case.left_out[0]
    now = lines(s)
    assert (now["B"]["verdict"], now["B"]["reason"]) == ("wait", "Over the price to buy at")
    s.upload(1, "B", {TODAY: 9}, TODAY)  # no other scan is needed
    now = lines(s)
    assert (now["B"]["verdict"], now["B"]["quantity"]) == ("buy", 66)  # 12% of 5,000 is 600
    assert (now["HELD"]["verdict"], now["COIN"]["verdict"]) == ("trim", "hold")  # 1,100 is over 20%
    assert scan["comparison"]["summary"] == "All alike" and scan["checked"] == 4
    # nothing but names, scores and the user's own reason reaches Claude
    assert [p for q, p in asked if q == "holding" and p.startswith("HELD.NS") and "New orders" in p]
    assert not any(x in p for _, p in asked for x in ("quantity", "amount", "share_now", '"cash"', "2900"))


def test_a_later_scan_takes_out_what_it_no_longer_picks(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    s.add_asset(1, Asset("B"), TODAY)  # by the user
    answers(monkeypatch)
    go(s)
    assert {"A", "B"} <= set(s.assets(1)) and s.cases(1)["A"].found and not s.cases(1)["B"].found
    answers(monkeypatch, comparison=shares(A=0, B=0))
    go(s)
    assert "A" not in s.assets(1) and "B" in s.assets(1)
    assert lines(s)["B"]["verdict"] == "skip"


def test_a_failed_comparison_or_check_leaves_what_was_known(
    s: Store, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fails(_: str) -> dict[str, Any]:
        raise RuntimeError("limit reached")

    answers(monkeypatch, comparison=shares(HELD=2))
    go(s)
    answers(monkeypatch, comparison=fails, holding=fails)
    job, scan = go(s)
    assert job["error"] == "" and (scan["comparison"], scan["comparison_error"]) == (None, "limit reached")
    case = s.cases(1)["HELD"]
    assert (case.verdict, case.share, case.sell_below, case.error) == ("stands", 2, 8, "limit reached")
    assert "The last check failed" in lines(s)["HELD"]["reason"]
    wrong = {"symbol": "MADEUP", "share": 50, "why": ""}
    far = {"symbol": "A.NS", "share": 500, "why": ""}
    said = {"summary": "", "overlaps": [], "weaker": [], "shares": [wrong, far]}
    assert comparison.usable(said, set(), {"A.NS"})["shares"] == [{**far, "share": 100}]


def test_one_stock_is_checked_alone(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    answers(monkeypatch, comparison=shares(HELD=7))
    go(s)
    s.upload(1, "HELD", {TODAY: 7}, TODAY)
    assert "under its sell price" in lines(s)["HELD"]["reason"]
    gone = {**STANDS, "verdict": "broken", "summary": "Lost it", "sources": ["https://a.b"]}
    asked = answers(monkeypatch, holding=gone)
    f, b = Finder(s), s.basket(1)
    assert b
    f.run(b, lambda step: f.check_one(b, "HELD", step))
    assert [q for q, _ in asked] == ["holding"] and '"sell_below": 8' in asked[0][1]
    assert (lines(s)["HELD"]["verdict"], s.cases(1)["HELD"].share) == ("sell", 7)


def analyze(s: Store) -> dict[str, Any]:
    f, b = Finder(s), s.basket(1)
    assert b
    f.run(b, lambda step: f.analyze(b, finder.rules_of(s, 1), step))
    return f.jobs[1]


def test_an_analysis_changes_the_cases_and_not_the_stocks(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    s.save_rules(1, {**(s.rules(1) or {}), "stocks": 3})  # one place: B stays out, to compare with
    answers(monkeypatch, comparison=shares(HELD=7))
    go(s)
    before, scan = s.assets(1), s.last_scan(1)
    assert scan and "A" in before and s.cases(1)["A"].found

    def meanwhile(prompt: str) -> dict[str, Any]:
        if prompt.startswith("HELD.NS"):  # the user sets a price while Claude works
            s.save_cases(1, {"HELD": replace(s.cases(1)["HELD"], sell_below=5, by="you")})
        return {**STANDS, "summary": "Still fine"}

    asked = answers(monkeypatch, holding=meanwhile, comparison=shares(HELD=9, A=0))
    assert analyze(s)["error"] == ""
    assert {q for q, _ in asked} == {"holding", "opinion", "comparison"}  # no search
    assert s.assets(1) == before and s.last_scan(1) == scan  # a pick that got no place stays too
    cases = s.cases(1)
    assert (cases["HELD"].summary, cases["HELD"].sell_below, cases["HELD"].share) == ("Still fine", 5, 7)
    assert cases["A"].share == 0 and lines(s)["A"]["verdict"] == "skip"
    # the same figures against the same companies give the same scores
    old = {x["symbol"]: x for x in scan["stocks"]}
    assert cases["HELD"].score == old["HELD.NS"]["score"] and cases["HELD"].scores == old["HELD.NS"]["scores"]
    whole = Finder(s).on_the_whole(1)
    assert whole and set(whole["volatility"]) == {"now", "after"} and whole["indexes"] == scan["indexes"]
    assert (
        whole and whole["comparison"]["shares"] and whole["scored_against"] == scan["at"] and not whole["old"]
    )


def test_prices_that_the_user_sets_during_a_scan_or_a_check_win(
    s: Store, monkeypatch: pytest.MonkeyPatch
) -> None:
    f, b = Finder(s), s.basket(1)
    assert b
    for work in (lambda: go(s), lambda: f.run(b, lambda step: f.check_one(b, "HELD", step))):
        s.save_cases(1, {"HELD": Case(day=TODAY, sell_below=7)})

        def meanwhile(_: str) -> dict[str, Any]:
            s.save_cases(1, {"HELD": replace(s.cases(1)["HELD"], sell_below=5, by="you")})
            return STANDS

        answers(monkeypatch, holding=meanwhile)
        work()
        assert (s.cases(1)["HELD"].sell_below, s.cases(1)["HELD"].by) == (5, "you")


def test_claude_out_of_reach_changes_nothing(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    def fails(_: str) -> dict[str, Any]:
        raise RuntimeError("limit reached")

    answers(monkeypatch)
    go(s)
    assert analyze(s)["error"] == ""
    f = Finder(s)
    before = s.assets(1), s.cases(1), s.last_scan(1), f.on_the_whole(1)
    answers(monkeypatch, holding=fails, opinion=fails, comparison=fails)
    assert "limit reached" in analyze(s)["error"] and "limit reached" in go(s)[0]["error"]
    assert (s.assets(1), s.cases(1), s.last_scan(1), f.on_the_whole(1)) == before
    answers(monkeypatch, holding={**STANDS, "summary": "New"}, comparison=fails)
    assert "not compared. limit reached" in analyze(s)["error"]
    assert s.cases(1)["HELD"].summary == "New" and f.on_the_whole(1) == before[3]


def test_an_analysis_without_a_scan_or_data(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    answers(monkeypatch)
    assert Finder(s).on_the_whole(1) is None
    assert analyze(s)["error"] == ""
    case = s.cases(1)["HELD"]
    assert (case.verdict, case.score, set(case.scores.values())) == ("stands", None, {None})
    monkeypatch.setattr(yahoo, "candidates", lambda *_: [])
    assert "only 0 of 1" in analyze(s)["error"] and s.cases(1)["HELD"] == case


def test_all_markets_are_read_and_a_company_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lists = {
        "GBP": {"SHEL.L": "Shell plc"},
        "USD": {"SHEL": "Shell plc", "ASML": "ASML Holding N.V.", "AAPL": "Apple Inc."},
        "EUR": {"APC.DE": "Apple Inc", "SAP.DE": "SAP SE"},
    }
    limits: dict[str, float] = {}

    def screen(c: Any, filters: Any, *_: Any) -> tuple[int, dict[str, str]]:
        limits[c.code] = filters[0]["min"]
        return 3, lists[c.code]

    def read(c: Any, wanted: list[str], _: Any) -> list[Any]:
        return [stock(x, 2 + 4 * i, price=10, currency=c.code) for i, x in enumerate(wanted)]

    rates = {"GBP": 1.0, "USD": 0.75, "EUR": 0.85}
    monkeypatch.setattr(yahoo, "screen", screen)
    monkeypatch.setattr(yahoo, "candidates", read)
    monkeypatch.setattr(yahoo, "index_closes", lambda _: {})
    monkeypatch.setattr(yahoo, "rate", lambda of, _: rates[of])
    monkeypatch.setattr(scripts, "run", lambda *_: scripts.Answer({TODAY: 8.5}, {}))
    s = Store(tmp_path)
    day = currencies()["GBP"].today()
    s.create("World", "GBP", "Good ones", day, ["GBP", "USD", "EUR"])
    s.add_asset(1, Asset("ASME.DE", "ASML Holding NV"), day)
    s.save_rules(1, Rules(from_bio=False, filters=[Limit(field="market_cap", min=750)]).model_dump())
    answers(monkeypatch, opinion={**GOOD, "verdict": "fits"})
    job, scan = go(s)
    assert job["error"] == "" and limits == {"GBP": 750, "USD": 1000, "EUR": pytest.approx(882.35, abs=0.01)}
    assert {x["symbol"] for x in scan["stocks"]} == {"SHEL.L", "AAPL", "SAP.DE", "ASME.DE"}
    cases = s.cases(1)
    assert set(cases) <= {"SHEL", "AAPL.US", "SAP.DE", "ASME.DE"} and "ASME.DE" in cases
    c = cases["ASME.DE"]  # set in euros, kept in pounds
    assert (c.currency, c.sell_below, c.own(c.sell_below)) == ("EUR", pytest.approx(6.8), pytest.approx(8))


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
    assert (
        question == "rules"
        and strategy.words(s.strategy(1)) in prompt
        and "Win export orders" in prompt
        and "(HELD)" in prompt
    )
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
    s.save_strategy(1, {**s.strategy(1), "text": "Cheap first"}, "", TODAY)
    go(s)
    assert [q for q, _ in asked if q == "rules"] == ["rules"] * 2 and "Cheap first" in asked[-1][1]


def test_filters_that_let_too_few_pass_are_widened(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    s.save_rules(1, {"stocks": 2})
    monkeypatch.setattr(finder, "ENOUGH", 1)
    wrong = {**SEARCH, "name": "wrong", "filters": [{"field": "exports", "min": 1, "max": None, "why": ""}]}
    wide = {**FROM_BIO, "angles": [{**SEARCH, "sectors": []}, wrong]}
    said = iter([{**FROM_BIO, "angles": [wrong]}, FROM_BIO, wide])

    def screen(c: Any, filters: Any, sectors: list[str], industries: list[str]) -> tuple[int, dict[str, str]]:
        yahoo.query(c, filters, sectors, industries)
        return (1, {"A.NS": "A"}) if sectors else (6, {"A.NS": "A", "B.NS": "B"})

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

    s.delete_asset(1, "B")  # followed since that scan, and then no longer asked about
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
    assert x["rules"]["stocks"] == 10 and "HELD.NS" in x["added"]
    how = {
        "text": "Cheap and growing",
        "value": 3,
        "trend": 0,
        "note": "Why not",
        "max_share": 25,
        "part_shares": True,
    }
    assert web.post("/api/baskets/1/strategy", json=how).json() == {"ok": True}
    b = web.get("/api/baskets/1").json()
    assert (b["strategy"]["value"], b["strategy"]["growth"], b["limits"]["max_share"]) == (3, 1, 25)
    assert b["changelog"][0]["type"] in ("event", "strategy") and b["to_do"] == b["now"]["to_do"]
    assert web.post("/api/baskets/1/strategy", json={"max_share": 200}).status_code == 400
    none = dict.fromkeys(("value", "quality", "growth", "trend"), 0)
    assert web.post("/api/baskets/1/strategy", json=none).status_code == 400
    mine = {"sell_below": 90, "review": SOON, "share": 15}
    assert web.post("/api/baskets/1/assets/HELD/case", json=mine).json() == {"ok": True}
    assert s.cases(1)["HELD"].by == "you" and s.cases(1)["HELD"].verdict == "stands"
    web.post("/api/baskets/1/assets/HELD/case", json={"claude": True})
    assert (s.cases(1)["HELD"].by, s.cases(1)["HELD"].sell_below) == ("Claude", 90)
    assert web.post("/api/baskets/1/assets/ZZZ/case", json=mine).status_code == 404
    assert web.post("/api/baskets/1/assets/ZZZ/check").status_code == 400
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
