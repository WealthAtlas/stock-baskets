from datetime import date, timedelta

import pytest

from baskets.business.growth import (
    Closes,
    Event,
    Kind,
    Part,
    Point,
    cash,
    change,
    history,
    parts,
    positions,
    units_moved,
)

D = [date(2026, 3, 2) + timedelta(days=i) for i in range(10)]


def ev(i: int, day: int, kind: Kind, amount: float = 0, symbol: str = "", quantity: float = 0) -> Event:
    return Event(i, D[day], kind, amount, symbol, quantity)


def at(events: list[Event], closes: Closes, day: int) -> Point:
    return history(events, closes, [D[day]])[0]


A: Closes = {"A": {D[0]: 100, D[1]: 110}}
START = [ev(1, 0, "money_in", 1000), ev(2, 0, "buy", 1000, "A", 10)]


def test_the_unit_price_follows_the_stock() -> None:
    a, b = history(START, A, D[:2])
    assert (a.value, a.units, a.unit_price) == (1000, 10, 100)
    assert (b.value, b.units, b.unit_price) == (1100, 10, 110)


def test_new_money_buys_units_and_does_not_look_like_growth() -> None:
    p = at([*START, ev(3, 1, "money_in", 1100)], A, 1)
    assert (p.value, p.units, p.unit_price) == (2200, 20, 110)


def test_money_put_straight_into_a_stock_does_not_look_like_growth() -> None:
    p = at([*START, ev(3, 1, "buy", 1100, "A", 10), ev(4, 1, "money_in", 1100)], A, 1)
    assert (p.value, p.units, p.unit_price) == (2200, 20, 110)


def test_swapping_one_stock_for_another_changes_nothing() -> None:
    swap = [*START, ev(3, 1, "sell", 1100, "A", 10), ev(4, 1, "buy", 1100, "B", 22)]
    p = at(swap, {**A, "B": {D[1]: 50}}, 1)
    assert (p.value, p.units, p.unit_price) == (1100, 10, 110)
    assert [x.symbol for x in positions(swap, {**A, "B": {D[1]: 50}}, D[1])] == ["B"]


def test_withdrawn_money_sells_units() -> None:
    events = [*START, ev(3, 1, "money_in", 1100), ev(4, 1, "money_out", 1100)]
    p = at(events, A, 1)
    assert (p.value, p.units, p.unit_price) == (1100, 10, 110)
    assert units_moved(events, A) == {1: 10, 3: 10, 4: -10}


SPLIT = [*START, ev(3, 1, "split", 0, "A", 2)]
HALVED: Closes = {"A": {D[0]: 100, D[1]: 50}}  # as traded


def test_a_split_is_not_a_crash() -> None:
    a, b = history(SPLIT, HALVED, D[:2])
    assert a.unit_price == b.unit_price == 100
    (p,) = positions(SPLIT, HALVED, D[1])
    assert (p.quantity, p.cost, p.value, p.growth) == (20, 1000, 1000, 0)
    assert positions(SPLIT, HALVED, D[0])[0].value == 1000  # the day before: 10 held at 100


def test_a_price_from_before_the_split_is_divided_until_there_is_a_new_one() -> None:
    events = [*START, ev(3, 2, "split", 0, "A", 2)]
    closes: Closes = {"A": {D[0]: 100, D[4]: 55}}
    assert [p.value for p in history(events, closes, D[:5])] == [1000, 1000, 1000, 1000, 1100]
    late = [
        *events,
        ev(4, 3, "money_in", 500),
        ev(5, 3, "buy", 500, "A", 10),
    ]  # bought after it, at a price from before
    assert at(late, closes, 3).value == 1500


def test_a_split_after_the_sale_changes_nothing() -> None:
    sold = [*START, ev(3, 1, "sell", 1000, "A", 10), ev(4, 2, "split", 0, "A", 2)]
    assert [p.unit_price for p in history(sold, {"A": {D[0]: 100}}, D[:3])] == [100, 100, 100]


def test_a_split_leaves_other_stocks_alone() -> None:
    events = [*SPLIT, ev(4, 0, "money_in", 100), ev(5, 0, "buy", 100, "B", 1)]
    assert at(events, {**HALVED, "B": {D[0]: 100}}, 0).value == 1100


def test_a_split_comes_before_the_trades_of_its_day() -> None:
    events = [*START, ev(3, 1, "sell", 250, "A", 5), ev(4, 1, "split", 0, "A", 2)]
    (p,) = positions(events, HALVED, D[1])
    assert (p.quantity, p.cost) == (15, 750)


def test_a_dividend_is_growth() -> None:
    p = at([*START, ev(3, 1, "dividend", 50, "A")], {"A": {D[0]: 100}}, 1)
    assert (p.value, p.units, p.unit_price) == (1050, 10, 105)


OUT = [*START, ev(3, 1, "sell", 1100, "A", 10), ev(4, 1, "money_out", 1100)]


def test_starting_again_after_everything_was_withdrawn() -> None:
    assert at(OUT, A, 2) == Point(D[2], 0, 0, 110)
    p = at([*OUT, ev(5, 3, "money_in", 220)], A, 3)
    assert (p.value, p.units, p.unit_price) == (220, 2, 110)


def test_a_dividend_after_everything_was_withdrawn_is_not_lost() -> None:
    p = at([*OUT, ev(5, 2, "dividend", 55, "A"), ev(6, 3, "money_in", 55)], A, 3)
    assert (p.value, p.units, p.unit_price) == (110, 1, 110)


def test_a_holiday_uses_the_last_close_and_says_which() -> None:
    assert at(START, A, 5).value == 1100
    (p,) = positions(START, A, D[5])
    assert (p.value, p.price_day) == (1100, D[1])


def test_a_stock_without_a_close_is_unknown_and_not_zero() -> None:
    assert at(START, {}, 1) == Point(D[1], None, 10, None)
    (p,) = positions(START, {}, D[1])
    assert (p.quantity, p.cost, p.value, p.growth, p.price_day) == (10, 1000, None, None, None)
    late = {"A": {D[1]: 110.0}}  # nothing before the first close either
    assert [p.value for p in history(START, late, D[:2])] == [None, 1100]


def test_units_are_unknown_when_money_came_in_at_an_unknown_value() -> None:
    late = {"A": {D[2]: 110.0}}
    events = [*START, ev(3, 1, "money_in", 500)]
    p = at(events, late, 2)
    assert (p.value, p.units, p.unit_price) == (1600, None, None)
    assert units_moved(events, late) == {1: 10, 3: None}


def test_units_are_known_again_once_everything_is_out() -> None:
    gone = [*START, ev(3, 1, "money_in", 500), ev(4, 2, "sell", 1000, "A", 10), ev(5, 2, "money_out", 1500)]
    p = at([*gone, ev(6, 3, "money_in", 200)], {}, 3)
    assert (p.value, p.units, p.unit_price) == (200, 2, 100)


def test_cost_is_the_average_of_what_is_left() -> None:
    events = [
        *START,
        ev(3, 1, "money_in", 1400),
        ev(4, 1, "buy", 1400, "A", 10),
        ev(5, 1, "sell", 550, "A", 5),
    ]
    (p,) = positions(events, A, D[1])
    assert (p.quantity, p.cost, p.value) == (15, 1800, 1650)
    assert p.growth == pytest.approx(1650 / 1800 - 1)
    assert cash(events) == 550


def test_a_rounding_rest_is_not_a_holding() -> None:
    thirds = [ev(1, 0, "money_in", 100), ev(2, 0, "buy", 100, "A", 1)]
    thirds += [ev(3 + i, 1, "sell", 33, "A", 1 / 3) for i in range(3)]
    assert positions(thirds, A, D[1]) == []


def points(events: list[Event], closes: Closes, day: int) -> dict[str, float | None]:
    return {p.symbol: p.points for p in parts(events, closes, D[day])}


def test_the_parts_add_up_to_the_growth() -> None:
    closes: Closes = {"A": {D[0]: 100, D[1]: 110, D[3]: 99}, "B": {D[1]: 50, D[2]: 60, D[3]: 45}}
    events = [
        *START,
        ev(3, 1, "money_in", 1100),
        ev(4, 1, "buy", 1000, "B", 20),
        ev(5, 2, "dividend", 30, "A"),
        ev(6, 2, "sell", 610, "B", 10),
        ev(7, 2, "money_out", 400),
        ev(8, 3, "sell", 440, "B", 10),
    ]
    now = at(events, closes, 3)
    found = parts(events, closes, D[3])
    assert [p.symbol for p in found] == ["A", "B"]
    assert [p.gain for p in found] == [20, 50]  # A: 990 + 30 - 1000. B: 610 + 440 - 1000
    assert now.value == 1000 + 1100 - 400 + 20 + 50
    assert now.unit_price is not None
    assert sum(p.points or 0 for p in found) == pytest.approx(now.unit_price - 100)
    # A by hand: +100 on 10 units, +30 on 20, then 1100 -> 990 on the units left after 400 came out at 2440 / 20
    assert found[0].points == pytest.approx(10 + 30 / 20 - 110 / (20 - 400 / 122))


def test_a_split_is_no_gain() -> None:
    assert parts(SPLIT, HALVED, D[1]) == [Part("A", 0, 0)]


def test_a_part_is_unknown_without_a_price() -> None:
    both = [*START, ev(3, 0, "money_in", 100), ev(4, 0, "buy", 100, "B", 1)]
    found = parts(both, A, D[1])
    assert found == [Part("A", 100, pytest.approx(100 / 11)), Part("B", None, None)]
    # money moved while B had no price: from then on nobody knows the units, but the gain in money is known
    later: Closes = {**A, "B": {D[2]: 130}}
    assert parts([*both, ev(5, 1, "money_in", 50)], later, D[2]) == [
        Part("A", 100, None),
        Part("B", 30, None),
    ]


def test_a_dividend_after_everything_was_withdrawn_is_a_gain_but_no_growth() -> None:
    events = [*OUT, ev(5, 2, "dividend", 55, "A")]
    assert parts(events, A, D[3]) == [Part("A", 155, 10)]


def test_events_after_today_are_not_held_yet() -> None:
    assert positions(START, A, D[0] - timedelta(days=1)) == []


def test_the_index_from_the_last_close_before_the_start() -> None:
    index = {D[0]: 200.0, D[3]: 220.0, D[4]: 100.0}
    assert change(index, D[2], D[3]) == pytest.approx(0.1)
    assert change(index, D[0], D[2]) == 0
    assert change(index, D[0] - timedelta(days=1), D[3]) is None
    assert change({}, D[0], D[3]) is None
