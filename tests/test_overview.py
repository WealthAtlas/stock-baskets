from datetime import date

import pytest

from baskets.business.growth import Event
from baskets.business.overview import chart, money_lines, stocks, summary

MON, TUE, WED = date(2026, 3, 2), date(2026, 3, 3), date(2026, 3, 4)
EVENTS = [
    Event(1, MON, "money_in", 1000),
    Event(2, MON, "buy", 600, "A", 6),
    Event(3, MON, "buy", 200, "B", 2),
]
CLOSES = {"A": {MON: 100.0, WED: 150.0}, "B": {MON: 100.0}}
INDEX = {MON: 50.0, TUE: 51.0, WED: 55.0}


def test_growth_next_to_the_index() -> None:
    s = summary(EVENTS, CLOSES, INDEX, WED)
    assert (s["value"], s["units"], s["since"]) == (1300, 10, MON)
    assert s["growth"] == pytest.approx(30)
    assert s["index_growth"] == pytest.approx(10)
    assert s["as_of"] == MON  # the oldest price behind it


def test_shares_add_up_and_the_largest_is_first() -> None:
    rows, money = stocks(EVENTS, CLOSES, WED)
    assert [r["symbol"] for r in rows] == ["A", "B"]
    assert money["value"] == 200
    assert sum(r["share"] for r in rows) + money["share"] == pytest.approx(100)


def test_a_missing_price_makes_the_figures_unknown() -> None:
    s = summary(EVENTS, {"A": CLOSES["A"]}, {}, WED)
    assert (s["value"], s["growth"], s["index_growth"], s["as_of"]) == (None, None, None, None)
    rows, money = stocks(EVENTS, {"A": CLOSES["A"]}, WED)
    assert [r["share"] for r in rows] == [None, None] and money["share"] is None


def test_an_empty_basket() -> None:
    assert summary([], {}, INDEX, WED)["growth"] is None
    assert chart([], {}, INDEX, WED) == []
    assert stocks([], {}, WED) == ([], {"value": 0, "share": None})


def test_the_chart_starts_both_lines_at_100() -> None:
    points = chart(EVENTS, CLOSES, INDEX, WED)
    assert points[0] == {"day": MON, "basket": 100, "index": 100}
    assert points[-1]["basket"] == pytest.approx(130) and points[-1]["index"] == pytest.approx(110)
    assert len(points) == 3


def test_units_are_not_final_before_the_day_is_over() -> None:
    assert money_lines(EVENTS, CLOSES, MON) == {1: {"units": 10, "final": False}}
    assert money_lines(EVENTS, CLOSES, TUE)[1]["final"]
