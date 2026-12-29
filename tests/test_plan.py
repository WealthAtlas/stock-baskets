from datetime import date, timedelta
from typing import Any

import pytest
from test_ranking import closes

from baskets.business.case import Case
from baskets.business.plan import Bounds, Line, Plan, Stock, basket_volatility, decide
from baskets.business.ranking import returns

TODAY = date(2026, 12, 29)
BOUNDS = Bounds(stocks=5, max_share=20, max_sector=35, min_cash=5)
GONE: dict[str, Any] = {
    "verdict": "broken",
    "summary": "Lost its main customer",
    "sources": ("https://a.b/c",),
}


def case(**more: Any) -> Case:
    x = {"verdict": "stands", "summary": "Fine", "share": 10, "score": 60, **more}
    return Case(day=TODAY, **x)


def held(symbol: str, value: float | None, price: float | None = 10, **more: Any) -> Stock:
    c = more.pop("case", None) or case(**{"sector": symbol, **more})
    quantity = (value or 100) / (price or 10)
    return Stock(symbol, symbol, quantity, value, 5, price, since=TODAY - timedelta(days=30), case=c)


def new(symbol: str, price: float | None = 10, **more: Any) -> Stock:
    return Stock(symbol, symbol, price=price, case=case(**{"verdict": "fits", "sector": symbol, **more}))


def make(
    stocks: list[Stock], cash: float, value: float | None, bounds: Bounds = BOUNDS
) -> tuple[Plan, dict[str, Line]]:
    p = decide(stocks, cash, value, bounds, TODAY)
    # what must hold for every plan
    spent = sum(x.amount or 0 for x in p.lines if x.verdict in ("buy", "more"))
    got = sum(x.amount or 0 for x in p.lines if x.verdict in ("sell", "trim"))
    if spent:
        assert value and spent <= cash + got - value * bounds.min_cash / 100 + 1e-6
    has = {s.symbol: s.quantity for s in stocks}
    assert all((x.quantity or 0) <= has[x.symbol] for x in p.lines if x.verdict in ("sell", "trim"))
    assert len([x for x in p.lines if x.verdict == "buy"]) <= max(0, bounds.stocks)
    return p, {x.symbol: x for x in p.lines}


def test_an_empty_basket_gets_the_shares_that_claude_gives() -> None:
    p, by = make([new("A", share=15), new("B", share=8), new("C", share=30)], 10_000, 10_000)
    assert {s: x.amount for s, x in by.items()} == {"A": 1500, "B": 800, "C": 2000}  # 20% is the user's most
    assert (by["A"].share_now, by["A"].share_after, by["A"].quantity) == (0, 15, 150)
    assert (p.at_risk, p.no_sell_price) == (0, [])


def test_whole_shares_unless_the_broker_sells_parts() -> None:
    _, by = make([new("DEAR", 1083.36, share=20)], 100, 100)
    assert (by["DEAR"].verdict, by["DEAR"].reason) == ("wait", "Its share of the basket buys no whole share")
    _, by = make([new("DEAR", 1083.36, share=20)], 100, 100, Bounds(5, 20, 35, 5, part_shares=True))
    assert by["DEAR"].verdict == "buy" and 19.9 < (by["DEAR"].amount or 0) <= 20


def test_only_broken_with_a_source_is_a_sale() -> None:
    p, by = make(
        [
            held("SOLD", 1000, **GONE),
            held("CLAIM", 1000, **{**GONE, "sources": ("heard it",)}),
            held("ODD", 1000, verdict="unclear"),
            held("NONE", 1000, share=0, share_why="A is better"),
            Stock("NEW", "NEW", 100, 1000, 5, 10),
            held("FELL", 1000, sell_below=10.0),
            held("ROSE", 1000, sell_above=10.0),
            held("DUE", 1000, review=TODAY),
            held("FINE", 1000, sell_below=9.0, sell_above=11.0, review=TODAY + timedelta(days=1)),
        ],
        1000,
        10_000,
    )
    looks = {"CLAIM", "ODD", "NONE", "NEW", "FELL", "ROSE", "DUE"}
    assert {s for s, x in by.items() if x.verdict == "look"} == looks
    assert (by["SOLD"].verdict, by["FINE"].verdict) == ("sell", "hold")
    assert (by["SOLD"].quantity, by["SOLD"].amount, by["SOLD"].share_after) == (100, 1000, 0)
    assert "without a source" in by["CLAIM"].reason and "under its sell price" in by["FELL"].reason
    assert p.lines[0].symbol == "SOLD" and by["FINE"].days == 30


def test_a_missing_or_old_price_sets_off_nothing() -> None:
    _, by = make([held("LOST", None, None, sell_below=50.0)], 0, None)
    assert (by["LOST"].verdict, by["LOST"].reason, by["LOST"].at_risk) == ("look", "It has no price", None)
    old = Stock("OLD", "OLD", 100, 1000, 5, 10, old=True, case=case(sell_below=50.0))
    _, by = make([old], 0, 1000, Bounds(5, 100, 100, 5))
    assert by["OLD"].reason == "Its price is old" and by["OLD"].to_sell_price is None
    stale = Stock("NEW", "NEW", price=10, old=True, case=case(verdict="fits"))
    assert make([stale], 1000, 1000)[1]["NEW"].verdict == "wait"


def test_a_new_one_waits_for_its_price_its_news_and_its_place() -> None:
    def said(**more: Any) -> tuple[str, str]:
        x = make([new("A", **more)], 10_000, 10_000)[1]["A"]
        assert x.verdict == "buy" or x.amount is None
        return x.verdict, x.reason

    assert said()[0] == "buy" and said(buy_at=10.0)[0] == "buy"
    assert said(buy_at=9.9) == ("wait", "Over the price to buy at")
    assert said(verdict="wait", summary="Results on Friday") == ("wait", "Results on Friday")
    assert said(sell_below=10.0)[0] == "wait" and said(review=TODAY)[0] == "look"
    assert said(verdict="wait", buy_at=10.0)[0] == "look"  # what was waited for has come
    assert said(share=None)[0] == "wait" and said(error="limit reached")[0] == "wait"
    assert said(verdict="skip", summary="Fraud") == ("skip", "Fraud") and said(share=0)[0] == "skip"
    full = [held("OLD", 1000), new("A", share=5), new("B", share=9)]
    _, by = make(full, 9000, 10_000, Bounds(2, 20, 35, 5))
    assert by["B"].verdict == "buy" and by["A"].reason == "The basket has all its stocks"
    _, by = make([held("OLD", 1000, **GONE), new("A")], 0, 1000, Bounds(1, 50, 50, 5))
    assert by["A"].amount == 100  # a sale frees the place and the money


def test_what_is_over_a_limit_is_trimmed_and_a_winner_under_it_runs_on() -> None:
    _, by = make([held("BIG", 3000), held("WINNER", 1900), held("C", 1000)], 4100, 10_000)
    assert by["BIG"].verdict == "trim" and by["BIG"].share_after == pytest.approx(20)
    assert (by["WINNER"].verdict, by["C"].verdict) == ("hold", "hold")
    cars = [held("GOOD", 1500, sector="Cars", share=12), held("BAD", 1500, sector="Cars", share=5)]
    cars.append(held("MID", 1500, sector="Cars", share=8))
    _, by = make(cars, 5500, 10_000)
    assert [by[s].verdict for s in ("GOOD", "BAD", "MID")] == [
        "hold",
        "trim",
        "hold",
    ]  # the least wanted first
    assert sum(by[s].share_after or 0 for s in ("GOOD", "BAD", "MID")) == pytest.approx(35)


def test_a_trim_never_sells_all() -> None:
    _, by = make([held("PART", 83, 1083.36)], 17, 100)  # part shares are held
    assert by["PART"].verdict == "trim" and by["PART"].share_after == pytest.approx(20, abs=0.1)
    _, by = make([held("ONE", 60, 60)], 40, 100)
    assert (by["ONE"].verdict, by["ONE"].quantity) == ("look", None) and "one share" in by["ONE"].reason
    _, by = make([held("TWO", 60, 30)], 40, 100)
    assert (by["TWO"].verdict, by["TWO"].quantity) == ("trim", 1)


def test_more_is_bought_only_when_nothing_speaks_against_it() -> None:
    def verdict(cash: float = 9000, **more: Any) -> str:
        return make([held("A", 1000, **more)], cash, 10_000)[1]["A"].verdict

    assert verdict(share=15) == "more" and verdict(share=10) == "hold"
    assert verdict(share=11) == "hold"  # too small a trade
    assert verdict(share=15, buy_at=9.0) == "hold" and verdict(share=15, verdict="unclear") == "look"
    assert verdict(share=15, cash=500) == "hold"  # that cash is to be kept


def test_what_is_at_risk_down_to_the_sell_prices() -> None:
    p, by = make([held("A", 2000, sell_below=9.0), held("B", 1000)], 7000, 10_000)
    assert by["A"].to_sell_price == pytest.approx(-10) and by["A"].at_risk == pytest.approx(200)
    assert (p.at_risk, p.no_sell_price) == (pytest.approx(2), ["B"])
    assert make([held("B", 1000)], 9000, 10_000)[0].at_risk is None  # unknown, not 0


def test_without_the_value_there_are_verdicts_and_no_amounts() -> None:
    p, by = make(
        [held("LOST", None, None), held("BIG", 9000), held("GONE", 100, **GONE), new("A")], 5000, None
    )
    assert {s: x.verdict for s, x in by.items()} == {
        "GONE": "sell",
        "LOST": "look",
        "BIG": "hold",
        "A": "wait",
    }
    assert all(x.amount is None and x.quantity is None and x.share_now is None for x in p.lines)
    assert "unknown" in by["A"].reason and p.at_risk is None
    assert "no money" in make([new("A")], 0, 0)[1]["A"].reason


def test_volatility_of_the_basket() -> None:
    moves = {"A": returns(closes(beat=2)), "B": returns(closes(beat=2))}
    alone = basket_volatility({"A": 1}, moves)
    assert alone and basket_volatility({"A": 0.6, "B": 0.2}, moves) == pytest.approx(alone * 0.8)  # cash
    assert basket_volatility({"A": 0.5, "C": 0.5}, moves) is None and basket_volatility({}, moves) == 0
