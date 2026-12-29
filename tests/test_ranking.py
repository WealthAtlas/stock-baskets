from datetime import date, timedelta
from typing import Any

import pytest

from baskets.business.ranking import (
    Basket,
    Candidate,
    Limits,
    Row,
    correlation,
    measures,
    percentile,
    rank,
    returns,
    split_money,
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
        "operating_margin": 10, "debt_to_equity": 50, "sales_growth_quarter": 10, "profit_growth_quarter": 10, "results_expected": None,
    }  # fmt: skip
    shape = {k: more.pop(k) for k in ("growth", "wobble") if k in more}
    turnover = more.pop("turnover", 1e9)
    return Candidate(symbol, {**figures, **more}, closes(beat=beat, **shape), turnover)


def run(candidates: list[Candidate], held: dict[str, str] | None = None, **more: Any) -> dict[str, Row]:
    b = Basket(**{"held": held or {}, "cash": 1000, "value": None, "stocks": 5, "max_share": 50, **more})
    known = {c.symbol: c.closes for c in candidates}
    return {r.symbol: r for r in rank(candidates, b, known, Limits(1e6), TODAY)}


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


def test_what_can_not_be_judged_is_left_out_with_the_reason() -> None:
    young = Candidate("YOUNG", stock("YOUNG").figures, dict(list(closes().items())[-100:]), 1e9)
    rows = run([
        stock("OK"), young, stock("THIN", turnover=1e5), stock("NOPRICE", price=None), stock("WILD", wobble=0.08),
        stock("SOON", results_expected=str(TODAY + timedelta(days=3))), stock("PAST", 6, results_expected=str(TODAY - timedelta(days=3))),
        stock("GAPS", 10, sales_growth_quarter=None, profit_growth_quarter=None),
    ])  # fmt: skip
    why = {s: r.why_not for s, r in rows.items()}
    assert why["OK"] == "" and why["PAST"] == ""
    assert (
        why["YOUNG"] == "Less than a year of prices"
        and why["THIN"] == "Too little traded"
        and why["NOPRICE"] == "No price"
    )
    assert why["WILD"].startswith("Moves too much") and why["SOON"] == "Results expected on 1 Jan"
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
    assert [s for s, r in rows.items() if r.picked] == ["S0", "E"]
    assert rows["S1"].why_not == "Already 1 in Tech"
    rows = run([stock("A", 2, roe=20), stock("B", 6, roe=10)], {"OLD": ""}, stocks=2)
    assert rows["A"].picked and rows["B"].why_not == "Others scored better"
    assert run([stock("A")], {"OLD": ""}, stocks=1)["A"].why_not == "The basket has all its stocks"


def test_money_goes_less_to_what_moves_more_and_never_over_the_most() -> None:
    assert split_money({"CALM": 10, "WILD": 30}, 1000, 900) == {
        "CALM": pytest.approx(750),
        "WILD": pytest.approx(250),
    }
    assert split_money({"CALM": 10, "WILD": 30}, 1000, 600) == {"CALM": 600, "WILD": pytest.approx(400)}
    assert split_money({"A": 10, "B": 30}, 1000, 200) == {"A": 200, "B": 200}  # the rest stays cash


def test_whole_shares_within_the_cash() -> None:
    rows = run([stock("A", 2, price=30), stock("B", 6, price=70)], max_share=100)
    picks = [r for r in rows.values() if r.picked]
    assert len(picks) == 2 and all(r.quantity and r.quantity * (r.price or 0) == r.amount for r in picks)
    total = sum(r.amount or 0 for r in picks)
    assert 900 <= total <= 1000 and sum(r.share or 0 for r in picks) == pytest.approx(total / 10)
    none = run([stock("A")], cash=0)["A"]
    assert none.picked and (none.quantity, none.amount, none.share) == (None, None, None)


def test_a_share_that_costs_too_much_gives_its_money_to_the_others() -> None:
    rows = run([stock("DEAR", 2, price=5000, roe=30), stock("A", 6), stock("B", 10)], max_share=50)
    assert not rows["DEAR"].picked and rows["DEAR"].why_not.startswith("One share costs more")
    assert (rows["A"].amount or 0) + (rows["B"].amount or 0) > 900


def test_the_most_is_of_the_whole_basket() -> None:
    assert run([stock("A")], value=4000, max_share=10)["A"].amount == 400


def test_cash_that_buys_not_one_share_still_gives_picks() -> None:
    rows = run([stock("A", 2, price=500), stock("B", 6, price=900)], cash=80)
    assert all(r.picked and r.quantity is None and r.amount is None for r in rows.values())
