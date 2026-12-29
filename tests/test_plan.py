from typing import Any

import pytest
from test_ranking import TODAY, closes, stock

from baskets.business.plan import Bounds, Holding, Line, Plan, propose, split_money, stability
from baskets.business.ranking import Limits, Row, returns, score

BOUNDS = Bounds(stocks=5, max_share=20, max_sector=35, min_cash=5)
FINE = {"verdict": "stands", "summary": "Fine", "sources": []}


def held(symbol: str, value: float | None, **more: Any) -> Holding:
    x = {"quantity": (value or 100) / 10, "price": 10, "volatility": 20, "score": 60, "check": FINE, **more}
    return Holding(symbol, symbol, x.pop("sector", symbol), value=value, growth=5, **x)


def new(*symbols: str, **more: Any) -> list[Row]:
    found = [stock(s, 6 + 4 * i, roe=50 - i, **more) for i, s in enumerate(symbols)]
    return score(found, [], [], Limits(1e6), TODAY)


def make(
    holdings: list[Holding],
    rows: list[Row],
    cash: float,
    value: float | None,
    bounds: Bounds = BOUNDS,
    against: dict[str, str] | None = None,
) -> tuple[Plan, dict[str, Line]]:
    moves = {r.symbol: returns(closes(beat=6 + 4 * i)) for i, r in enumerate(rows)}
    p = propose(holdings, rows, moves, against or {}, cash, value, bounds)
    # what must hold for every plan
    spent = sum(x.amount or 0 for x in p.lines if x.verdict in ("buy", "more"))
    got = sum(x.amount or 0 for x in p.lines if x.verdict in ("sell", "trim"))
    if spent:
        assert value and spent <= cash + got - value * bounds.min_cash / 100 + 1e-6
    has = {h.symbol: h.quantity for h in holdings}
    assert all((x.quantity or 0) <= has[x.symbol] for x in p.lines if x.verdict in ("sell", "trim"))
    return p, {x.symbol: x for x in p.lines}


def test_money_goes_less_to_what_moves_more_and_keeps_both_limits() -> None:
    apart = {"CALM": "A", "WILD": "B"}
    two = {"CALM": 10.0, "WILD": 30.0}
    assert split_money(two, apart, 1000, 900, {}) == pytest.approx({"CALM": 750, "WILD": 250})
    assert split_money(two, apart, 1000, 600, {}) == pytest.approx({"CALM": 600, "WILD": 400})
    assert split_money(two, apart, 1000, 200, {}) == pytest.approx({"CALM": 200, "WILD": 200})  # rest: cash
    three, sectors = {"A": 10.0, "B": 10.0, "C": 10.0}, {"A": "Cars", "B": "Cars", "C": "Banks"}
    got = split_money(three, sectors, 900, 500, {"Cars": 350, "Banks": 900})
    assert got == pytest.approx({"A": 175, "B": 175, "C": 500})
    assert split_money(three, sectors, 900, 500, {"Cars": 0, "Banks": 900})["A"] == 0
    assert split_money(three, dict.fromkeys(three, ""), -5, 500, {}) == {"A": 0, "B": 0, "C": 0}


def test_an_empty_basket_gets_its_first_buys() -> None:
    p, by = make([], new("A", "B", "C", "D", "E", "F"), 10_000, 10_000)
    assert [x.verdict for x in p.lines] == ["buy"] * 5
    assert all(x.quantity == int(x.quantity or 0) and 0 < (x.amount or 0) <= 2000 for x in p.lines)
    assert p.after.cash == pytest.approx(5, abs=1) and p.now.cash == 100
    assert sum(x.share_after or 0 for x in p.lines) + (p.after.cash or 0) == pytest.approx(100)
    assert (by["A"].share_now, p.now.volatility) == (0, 0) and p.after.volatility


def test_only_broken_with_a_source_is_a_sale() -> None:
    broken = {"verdict": "broken", "summary": "Lost its main customer", "sources": ["https://a.b/c"]}
    p, by = make(
        [
            held("SOLD", 1000, check=broken),
            held("CLAIM", 1000, check={**broken, "sources": ["heard it"]}),
            held("WEAK", 1000, score=5),
            held("ODD", 1000, check={**FINE, "verdict": "unclear"}),
            held("SILENT", 1000, check=None, check_error="limit reached"),
            held("FINE", 1000, score=40),
        ],
        [],
        4000,
        10_000,
    )
    assert {s: x.verdict for s, x in by.items()} == {
        "SOLD": "sell", "CLAIM": "look", "WEAK": "look", "ODD": "look", "SILENT": "look", "FINE": "hold",
    }  # fmt: skip
    assert (by["SOLD"].quantity, by["SOLD"].amount, by["SOLD"].share_after) == (100, 1000, 0)
    assert "without a source" in by["CLAIM"].reason and "limit reached" in by["SILENT"].reason
    assert p.after.cash == 50 and p.lines[0].symbol == "SOLD"


def test_a_sale_frees_a_place_and_a_skipped_stock_never_takes_it() -> None:
    broken = {"verdict": "broken", "summary": "Fraud", "sources": ["https://a.b"]}
    one = Bounds(1, 50, 50, 5)
    rows = new("A", "B")
    _, by = make([held("OLD", 1000, check=broken)], rows, 0, 1000, one, {"A": "Claude: Fraud"})
    assert set(by) == {"OLD", "B"} and by["B"].amount == 500 and rows[0].why_not == "Claude: Fraud"
    _, by = make([held("OLD", 1000)], new("A"), 500, 1500, one)
    assert "A" not in by


def test_what_is_over_a_limit_is_trimmed_and_a_winner_under_it_runs_on() -> None:
    _, by = make([held("BIG", 3000), held("WINNER", 1900, volatility=60), held("C", 1000)], [], 4100, 10_000)
    assert by["BIG"].verdict == "trim" and by["BIG"].share_after == pytest.approx(20, abs=0.2)
    assert by["WINNER"].verdict == "hold"
    cars = [held(s, 1250, sector="Cars", score=x) for s, x in (("GOOD", 80), ("BAD", 45), ("MID", 60))]
    cars[1] = held("BAD", 1500, sector="Cars", score=45)
    _, by = make(cars, [], 6000, 10_000)
    assert (by["GOOD"].verdict, by["BAD"].verdict) == ("hold", "trim")  # the lowest score first
    after = sum(by[s].share_after or 0 for s in ("GOOD", "BAD", "MID"))
    assert after == pytest.approx(35, abs=0.1)


def test_a_trim_never_sells_all() -> None:
    _, by = make([held("PART", 60, quantity=0.5, price=None)], [], 40, 100)  # part shares are held
    assert by["PART"].verdict == "trim" and by["PART"].share_after == pytest.approx(20, abs=0.1)
    _, by = make([held("ONE", 60, quantity=1, price=60)], [], 40, 100)
    assert (by["ONE"].verdict, by["ONE"].quantity) == ("look", None) and "one share" in by["ONE"].reason
    _, by = make([held("TWO", 60, quantity=2, price=30)], [], 40, 100)
    assert (by["TWO"].verdict, by["TWO"].quantity) == ("trim", 1)


def test_more_is_bought_only_when_nothing_speaks_against_it() -> None:
    def verdict(**more: Any) -> str:
        return make([held("A", 1000, **more)], [], 9000, 10_000)[1]["A"].verdict

    assert verdict() == "more"
    assert verdict(score=49) == "hold" and verdict(results="Results expected on 1 Jan") == "hold"
    assert verdict(problem="Too little traded") == "look" and verdict(volatility=None) == "look"
    assert make([held("A", 1000)], [], 500, 10_000)[1]["A"].verdict == "hold"  # that cash is to be kept
    _, by = make([held("A", 1000), held("B", 1000)], [], 700, 2700, Bounds(5, 40, 100, 5))
    assert (by["A"].amount or 0) > 0 and sum(x.amount or 0 for x in by.values()) <= 565


def test_small_trades_are_left_out() -> None:
    assert make([held("A", 2010)], [], 7990, 10_000)[1]["A"].verdict == "hold"
    assert make([held("A", 1850)], [], 8150, 10_000)[1]["A"].verdict == "hold"


def test_without_the_value_there_are_verdicts_and_no_amounts() -> None:
    broken = {"verdict": "broken", "summary": "Fraud", "sources": ["https://a.b"]}
    holdings = [held("LOST", None), held("BIG", 9000), held("GONE", 100, check=broken)]
    p, by = make(holdings, new("A"), 5000, None)
    assert {s: x.verdict for s, x in by.items()} == {
        "GONE": "sell",
        "LOST": "hold",
        "BIG": "hold",
        "A": "buy",
    }
    assert all(x.amount is None and x.quantity is None and x.share_now is None for x in p.lines)
    assert "unknown" in by["A"].reason and p.now.invested is None


def test_a_share_that_costs_too_much_gives_its_place_to_the_next() -> None:
    rows = score(
        [stock("DEAR", 6, price=5000, roe=50), stock("A", 10, roe=40), stock("B", 14, roe=30)],
        [], [], Limits(1e6), TODAY,
    )  # fmt: skip
    _, by = make([], rows, 2000, 2000, Bounds(1, 50, 50, 5))
    assert set(by) == {"A"} and rows[0].why_not.startswith("Its part of the money")
    _, by = make([], new("X", "Y", price=900), 80, 80)  # for none of them: named, without amounts
    assert set(by) == {"X", "Y"} and all(x.amount is None for x in by.values())


def test_a_weak_stock_names_a_much_better_one_that_was_not_picked() -> None:
    rows = new("A")
    _, by = make([held("OLD", 1000, score=10)], rows, 0, 1000, Bounds(1, 100, 100, 0))
    assert rows[0].score and "A was not picked and scores" in by["OLD"].reason
    _, by = make([held("OLD", 1000, score=10)], new("A"), 0, 1000, Bounds(1, 100, 100, 0), {"A": "Claude: x"})
    assert "not picked" not in by["OLD"].reason


def test_stability() -> None:
    moves = {"A": returns(closes(beat=2)), "B": returns(closes(beat=2))}
    s = stability({"A": 600, "B": 200}, {"A": "Cars", "B": ""}, 200, moves)
    assert (s.stock, s.stock_share, s.sector, s.cash) == (
        "A",
        60,
        "Cars",
        20,
    ) and s.invested == pytest.approx(80)
    alone = stability({"A": 100}, {"A": "Cars"}, 0, moves).volatility
    assert alone and s.volatility == pytest.approx(alone * 0.8)  # cash doesn't move
    assert stability({"A": 1, "C": 1}, {}, 0, moves).volatility is None
    few = {"A": dict(list(moves["A"].items())[:50])}
    assert stability({"A": 1}, {}, 0, few).volatility is None
