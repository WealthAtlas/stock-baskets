from datetime import date

import pytest

from baskets.business.growth import Event
from baskets.business.overview import (
    assets,
    chart,
    contributions,
    jumps,
    money_lines,
    slices,
    stock_chart,
    summary,
)

MON, TUE, WED = date(2026, 3, 2), date(2026, 3, 3), date(2026, 3, 4)
EVENTS = [
    Event(1, MON, "money_in", 1000),
    Event(2, MON, "buy", 600, "A", 6),
    Event(3, MON, "buy", 200, "B", 2),
]
CLOSES = {"A": {MON: 100.0, WED: 150.0}, "B": {MON: 100.0}}
INDEX = {"I": {MON: 50.0, TUE: 51.0, WED: 55.0}}


def test_growth_next_to_the_index() -> None:
    s = summary(EVENTS, CLOSES, INDEX, WED)
    assert (s["value"], s["units"], s["since"]) == (1300, 10, MON)
    assert s["growth"] == pytest.approx(30)
    assert s["index_growth"] == {"I": pytest.approx(10)}
    assert s["as_of"] == MON  # the oldest price behind it


def test_shares_add_up_and_the_largest_is_first() -> None:
    rows, money = assets(EVENTS, CLOSES, WED)
    assert [r["symbol"] for r in rows] == ["A", "B"]
    assert money["value"] == 200
    assert sum(r["share"] for r in rows) + money["share"] == pytest.approx(100)


def test_a_missing_price_makes_the_figures_unknown() -> None:
    s = summary(EVENTS, {"A": CLOSES["A"]}, {"I": {}}, WED)
    assert (s["value"], s["growth"], s["index_growth"], s["as_of"]) == (None, None, {"I": None}, None)
    assert s["gain"] is None
    rows, money = assets(EVENTS, {"A": CLOSES["A"]}, WED)
    assert [r["share"] for r in rows] == [None, None] and money["share"] is None


def test_an_empty_basket() -> None:
    assert summary([], {}, INDEX, WED)["growth"] is None
    assert chart([], {}, INDEX, WED) == []
    assert assets([], {}, WED) == ([], {"value": 0, "share": None})


def test_capital_and_cash() -> None:
    s = summary([*EVENTS, Event(4, TUE, "money_out", 150)], CLOSES, INDEX, WED)
    assert (s["capital"], s["cash"], s["gain"]) == (850, 50, 300)


def test_contributions_add_up_to_the_growth_and_keep_what_was_sold() -> None:
    events = [*EVENTS, Event(4, TUE, "sell", 190, "B", 2)]
    rows = contributions(events, CLOSES, WED)
    assert [(r["symbol"], r["gain"], r["held"]) for r in rows] == [("A", 300, True), ("B", -10, False)]
    assert sum(r["points"] for r in rows) == pytest.approx(summary(events, CLOSES, INDEX, WED)["growth"])
    unknown = contributions(EVENTS, {"B": CLOSES["B"]}, WED)
    assert [(r["symbol"], r["gain"]) for r in unknown] == [("B", 0), ("A", None)]


def test_a_missing_split_is_noticed() -> None:
    closes = {"A": {MON: 100.0, TUE: 51.0, WED: 52.0}}
    (j,) = jumps(EVENTS, closes)
    assert (j["symbol"], j["day"], j["change"]) == ("A", TUE, pytest.approx(-49))
    assert jumps([*EVENTS, Event(4, TUE, "split", 0, "A", 2)], closes) == []
    assert len(jumps(EVENTS, {"A": {MON: 10.0, TUE: 20.0}})) == 1
    sold = [*EVENTS, Event(4, MON, "sell", 600, "A", 6)]
    assert jumps(sold, closes) == []  # not held any more
    assert jumps(EVENTS, {"A": {MON: 100.0, TUE: 65.0, WED: 100.0}}) == []


def test_the_chart_without_an_index_uses_the_days_of_the_prices() -> None:
    points = chart(EVENTS, {"A": {MON: 100.0, TUE: 110.0}, "B": {MON: 100.0}}, {}, WED)
    assert [(p["day"], p["indexes"]) for p in points] == [(MON, {}), (TUE, {}), (WED, {})]


def test_the_chart_has_the_days_of_every_index() -> None:
    points = chart(EVENTS, CLOSES, {"I": {MON: 50.0, WED: 55.0}, "J": {TUE: 10.0}}, WED)
    assert [(p["day"], p["indexes"]) for p in points] == [
        (MON, {"I": 100, "J": None}),
        (TUE, {"I": 100, "J": None}),  # J has no price at the start, so its growth is unknown
        (WED, {"I": pytest.approx(110), "J": None}),
    ]


def test_the_chart_starts_both_lines_at_100() -> None:
    points = chart(EVENTS, CLOSES, INDEX, WED)
    assert points[0] == {"day": MON, "basket": 100, "indexes": {"I": 100}, "value": 1000, "capital": 1000}
    assert points[-1]["basket"] == pytest.approx(130) and points[-1]["indexes"]["I"] == pytest.approx(110)
    assert len(points) == 3


def test_units_are_not_final_before_the_day_is_over() -> None:
    assert money_lines(EVENTS, CLOSES, MON) == {1: {"units": 10, "final": False}}
    assert money_lines(EVENTS, CLOSES, TUE)[1]["final"]


def test_the_chart_follows_the_capital() -> None:
    points = chart([*EVENTS, Event(4, WED, "money_out", 150)], CLOSES, INDEX, WED)
    assert [(p["value"], p["capital"]) for p in points] == [(1000, 1000), (1000, 1000), (1150, 850)]


def test_a_pie_adds_up_and_is_not_drawn_from_unknown_values() -> None:
    pie = slices([("A", 30.0), ("B", 50.0), ("A", 20.0), ("Cash", 0.0)])
    assert pie == [{"name": "A", "value": 50, "share": 50}, {"name": "B", "value": 50, "share": 50}]
    many = slices([(str(i), float(i)) for i in range(1, 11)], most=4)
    assert many and [x["name"] for x in many] == ["10", "9", "8", "7 others"]
    assert sum(x["share"] for x in many) == pytest.approx(100)
    assert slices([("A", 30.0), ("B", None)]) is None
    assert slices([("Cash", 0.0)]) == []


def test_a_stock_over_time() -> None:
    events = [
        Event(1, MON, "money_in", 1000),
        Event(2, TUE, "buy", 600, "A", 6),
        Event(3, WED, "split", 0, "A", 2),
        Event(4, WED, "sell", 330, "A", 6),
    ]
    rows = stock_chart(events, {"A": {MON: 90.0, TUE: 110.0, WED: 55.0}}, "A", WED)
    # in today's shares the split is no fall; nothing is held on Monday, and half is sold on Wednesday
    assert [(r["price"], r["cost"], r["value"]) for r in rows] == [
        (45, None, None),
        (55, 600, 660),
        (55, 300, 330),
    ]
    late = stock_chart(events, {"A": {MON: 90.0, TUE: 110.0}}, "A", WED)
    assert (late[-1]["day"], late[-1]["price"], late[-1]["value"]) == (WED, 55, 330)
    assert stock_chart(events, {"A": {TUE: 110.0, WED: 55.0}}, "A", TUE)[-1]["price"] == 110
    assert stock_chart(events, {}, "A", WED) == []
