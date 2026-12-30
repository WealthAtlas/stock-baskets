from datetime import date, timedelta
from typing import Any

import pytest

from baskets.business.ranking import (
    Basket,
    Candidate,
    Row,
    correlation,
    measures,
    percentile,
    pick,
    price_levels,
    returns,
    score,
    sector_medians,
    shortlist,
)

TODAY = date(2026, 12, 29)
DAYS = [TODAY - timedelta(days=299 - i) for i in range(300)]


def closes(growth: float = 0.001, wobble: float = 0.01, beat: int = 2) -> dict[date, float]:
    """A price that goes up by `growth` a day, with a swing every `beat` days: stocks with another beat move apart."""
    out, x = {}, 100.0
    for i, d in enumerate(DAYS):
        x *= 1 + growth + (wobble if i % beat < beat / 2 else -wobble)
        out[d] = x
    return out


def stock(symbol: str, beat: int = 2, price: float = 10, **more: Any) -> Candidate:
    figures = {
        "name": symbol, "sector": symbol, "price": price, "pe": 20, "pb": 2, "ev_to_ebitda": 10, "cash_yield": 5, "roe": 15,
        "operating_margin": 10, "debt_to_equity": 50, "sales_growth_quarter": 10, "profit_growth_quarter": 10, "results_expected": None, "currency": "INR",
    }  # fmt: skip
    shape = {k: more.pop(k) for k in ("growth", "wobble") if k in more}
    turnover = more.pop("turnover", 1e9)
    return Candidate(symbol, {**figures, **more}, closes(beat=beat, **shape), turnover, 1e6)


def run(candidates: list[Candidate], held: dict[str, str] | None = None, stocks: int = 5) -> dict[str, Row]:
    rows = score(candidates, held or {}, [])
    moves = {c.symbol: returns(c.closes) for c in candidates}
    pick([r for r in rows if not r.held], Basket(held or {}, stocks), moves, {})
    return {r.symbol: r for r in rows}


def test_percentiles() -> None:
    assert [percentile(x, [1, 2, 3]) for x in (1, 2, 3)] == [0, 50, 100]
    assert percentile(2, [1, 2, 2, 3]) == 50 and percentile(5, [5]) == 50


def test_a_loss_is_the_worst_value_and_not_unknown() -> None:
    assert measures(stock("A", pe=None, earnings_per_share=-3))["earnings_yield"] == 0
    assert measures(stock("A", pe=None, earnings_per_share=None))["earnings_yield"] is None
    assert measures(stock("A", pe=20))["earnings_yield"] == 5
    assert measures(stock("A", pb=-4))["book_yield"] == 0


def test_the_trend_leaves_out_the_last_month() -> None:
    flat = dict.fromkeys(DAYS, 100.0)
    late = {**flat, **{d: 200.0 for d in DAYS[-10:]}}
    m = measures(Candidate("A", {}, late, 1))
    assert m["return_12m"] == 0 and m["return_6m"] == 0
    assert m["above_200d"] == pytest.approx((200 / 105 - 1) * 100)


def test_the_better_stock_comes_first_and_debt_counts_against() -> None:
    rows = run(
        [
            stock("BAD", 2, pe=40, roe=5, debt_to_equity=200),
            stock("GOOD", 6, pe=10, roe=30, debt_to_equity=10),
        ]
    )
    assert list(rows) == ["GOOD", "BAD"]
    assert rows["GOOD"].scores["value"] == pytest.approx((100 + 50 * 3) / 4)
    assert rows["GOOD"].scores["quality"] == pytest.approx((100 + 50 + 100) / 3)


def test_a_stock_is_compared_with_its_own_sector() -> None:
    banks = [stock(f"B{i}", 2 + 2 * i, sector="Banks", pe=5 + i) for i in range(8)]
    tech = [stock(f"T{i}", 3 + 2 * i, sector="Tech", pe=40 + i) for i in range(8)]
    rows = run(banks + tech)
    assert rows["T0"].scores["value"] == rows["B0"].scores["value"]  # each the cheapest of its own


def test_the_strategy_says_what_counts() -> None:
    cheap, strong = stock("CHEAP", 2, pe=5, roe=5), stock("STRONG", 6, pe=50, roe=50)

    def first(**weights: float) -> str:
        return score([cheap, strong], [], [], {"value": 0, "quality": 0, "growth": 0, "trend": 0, **weights})[
            0
        ].symbol

    assert (first(value=3), first(quality=3), first(value=1, quality=3)) == ("CHEAP", "STRONG", "STRONG")
    gaps = stock("GAPS", 10, sales_growth_quarter=None, profit_growth_quarter=None)
    rows = {r.symbol: r for r in score([cheap, strong, gaps], [], [], {"value": 1, "growth": 0})}
    assert rows["GAPS"].score is not None  # what doesn't count may be unknown


def test_where_the_price_has_been_is_in_todays_money() -> None:
    x = price_levels(Candidate("A", {"price": 5.0}, dict.fromkeys(DAYS, 500.0), 1))
    assert x["average_200d"] == x["low_52w"] == x["high_3m"] == 5
    assert price_levels(Candidate("A", {"price": None}, dict.fromkeys(DAYS, 500.0), 1)) == {}


def test_what_can_not_be_judged_is_left_out_with_the_reason() -> None:
    young = Candidate("YOUNG", stock("YOUNG").figures, dict(list(closes().items())[-100:]), 1e9, 1e6)
    rows = run([
        stock("OK"), young, stock("THIN", turnover=1e5), stock("NOPRICE", price=None),
        stock("GAPS", 10, sales_growth_quarter=None, profit_growth_quarter=None),
    ])  # fmt: skip
    why = {s: r.why_not for s, r in rows.items()}
    assert why["OK"] == ""
    assert (
        why["YOUNG"] == "Less than a year of prices"
        and why["THIN"] == "Too little traded"
        and why["NOPRICE"] == "No price"
    )
    assert why["GAPS"] == "Too few figures for growth" and rows["GAPS"].score is None


def test_no_twin_of_what_is_held_or_picked() -> None:
    rows = run(
        [stock("HELD", 2, sector="X"), stock("TWIN", 2), stock("OTHER", 6), stock("OTHER2", 6)], {"HELD": "X"}
    )
    assert (rows["TWIN"].why_not, rows["HELD"].why_not) == ("Moves with HELD", "Held")
    assert rows["OTHER"].picked and rows["OTHER2"].why_not == "Moves with OTHER"
    assert rows["HELD"].score is not None and not rows["HELD"].picked


def test_correlation_needs_enough_days() -> None:
    a = returns(closes(beat=2))
    assert correlation(a, a) == pytest.approx(1)
    assert correlation(a, dict(list(a.items())[-50:])) is None
    assert abs(correlation(a, returns(closes(beat=6))) or 0) < 0.5


def test_places_and_sectors_are_limited() -> None:
    many = [stock(f"S{i}", 2 * i + 2, sector="Tech", roe=30 - i) for i in range(4)]
    rows = run([*many, stock("E", 20, sector="Energy", roe=1)], stocks=3)
    assert sum(r.picked for s, r in rows.items() if s[0] == "S") == 3  # the plan limits sectors, in money
    rows = run([stock("A", 2, roe=20), stock("B", 6, roe=10)], {"OLD": ""}, stocks=2)
    assert rows["A"].picked and rows["B"].why_not == "Others came first"
    assert run([stock("A")], {"OLD": ""}, stocks=1)["A"].why_not == "The basket has all its stocks"


def test_the_shortlist_takes_from_every_angle_and_leaves_out_what_could_not_be_picked() -> None:
    many = [stock(f"S{i}", 2 * i + 2, sector=f"X{i}", roe=30 - i) for i in range(6)]
    cars = [stock(f"C{i}", 2 * i + 14, sector="Cars", roe=10 - i) for i in range(5)]
    rows = score([*many, *cars, stock("OWN", 40, roe=99)], {"H": "Cars"}, ["OWN"])
    for r in rows:
        r.angles = ["growing"] if r.symbol.startswith("C") else ["cheap"]
    moves = {c.symbol: returns(c.closes) for c in [*many, *cars]}
    order = [r.symbol for r in rows]
    short = [
        r.symbol for r in shortlist(rows, Basket({"H": "Cars"}, 5), moves, 6, {"S0": "Not for this: a bank"})
    ]
    cheap, growing = ([s for s in short if s[0] == x] for x in "SC")
    # 2 more than the places, so 3 in one sector instead of 2, with the one that is held
    assert (len(cheap), len(growing)) == (4, 2)
    assert {s[0] for s in short[:2]} == {"S", "C"}  # in turns
    assert cheap == [s for s in order if s[0] == "S" and s != "S0"][:4]  # the best of each
    assert growing == [s for s in order if s[0] == "C"][:2]
    why = {r.symbol: r.why_not for r in rows}
    assert why["S0"].startswith("Not for this") and "Already 3 in Cars" in why.values()
    assert why[cheap[0]] == "" and any(x.startswith("Not on the shortlist") for x in why.values())
    full = shortlist(rows, Basket({"H": "Cars", "I": "Cars"}, 5), moves, 6, {})
    assert full and not any(r.sector == "Cars" for r in full)


def test_the_median_of_a_sector_leaves_losses_out_of_a_multiple() -> None:
    some = [measures(stock(str(i), pe=10 + i, roe=i)) for i in range(9)]
    loss = measures(stock("L", pe=None, earnings_per_share=-1, roe=None))
    found = sector_medians([*some, loss])
    assert found["pe"] == pytest.approx(14) and found["roe"] == 4
    assert "pe" not in sector_medians([*some[:7], loss])  # 7 are too few
