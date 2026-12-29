from dataclasses import replace
from datetime import date, timedelta
from typing import Any

import pytest

from baskets.business.case import (
    Case,
    after_splits,
    checked,
    follow,
    from_json,
    reached,
    set_by_user,
    to_json,
)
from baskets.business.changes import Refused

TODAY = date(2026, 12, 29)
SOON = TODAY + timedelta(days=30)
SAID = {"buy_at": 95, "sell_below": 80, "sell_above": 130, "review": str(SOON)}


def test_prices_that_can_not_be_right_are_left_out() -> None:
    good, wrong = checked(SAID, 100, TODAY)
    assert good == {"buy_at": 95, "sell_below": 80, "sell_above": 130, "review": SOON} and wrong == []

    def left(price: float | None = 100, **more: Any) -> tuple[dict[str, Any], int]:
        x, wrong = checked({**SAID, **more}, price, TODAY)
        return x, len(wrong)

    assert left(buy_at=120)[0]["buy_at"] is None and left(buy_at=120)[1] == 0  # that is today
    x, n = left(sell_below=97)  # under today's price, and over the one to buy at
    assert (x["sell_below"], n) == (None, 1)
    x, n = left(sell_above=90, buy_at=None)
    assert (x["sell_above"], n) == (None, 1)
    assert left(sell_below=-1)[0]["sell_below"] is None
    assert left(review=str(TODAY)) == ({**good, "review": None}, 1) and left(review="soon")[1] == 1
    x, _ = left(None)
    assert (x["buy_at"], x["sell_below"], x["sell_above"], x["review"]) == (None, None, None, SOON)


def test_it_is_saved_as_it_is() -> None:
    c = Case(TODAY, "fits", "Good", news=("a",), review=SOON, sell_below=80.0, currency="EUR", rate=0.87)
    assert from_json(to_json(c)) == c and from_json({**to_json(c), "later": 1}) == c
    assert c.own(87) == pytest.approx(100)


def test_a_split_divides_the_prices() -> None:
    c = after_splits(Case(TODAY, buy_at=90.0, sell_below=80.0, sell_above=None), 10)
    assert (c.buy_at, c.sell_below, c.sell_above) == (9, 8, None)


def test_the_users_own_prices_stay_and_claudes_are_replaced() -> None:
    old = Case(TODAY, "stands", share=12, sell_below=80.0, review=TODAY, found=True)
    new = Case(TODAY, "unclear", "Hm", sell_below=70.0, review=SOON)
    x = follow(new, old)
    assert (x.verdict, x.sell_below, x.lowered_from, x.share, x.found) == ("unclear", 70, 80, 12, True)
    assert follow(replace(new, sell_below=90.0), old).lowered_from is None
    mine = set_by_user(
        old, TODAY, buy_at=None, sell_below=85, sell_above=None, review=None, wrong_if="", share=15
    )
    x = follow(replace(new, share=3), mine)
    assert (x.verdict, x.sell_below, x.share, x.by, x.review) == ("unclear", 85, 15, "you", None)
    due = follow(new, replace(mine, review=TODAY))
    assert (due.sell_below, due.review) == (85, SOON)  # a day that has come needs a new one
    failed = follow(Case(TODAY, error="limit reached"), old)
    assert (failed.verdict, failed.sell_below, failed.error) == ("stands", 80, "limit reached")


def test_the_user_can_not_set_what_makes_no_sense() -> None:
    def put(**more: Any) -> Case:
        x: dict[str, Any] = dict.fromkeys(("buy_at", "sell_below", "sell_above", "review", "share"))
        return set_by_user(None, TODAY, **{**x, "wrong_if": "", **more})

    assert put(sell_below=80, sell_above=120).sell_below == 80
    for wrong in (
        {"sell_below": 0}, {"sell_below": 120, "sell_above": 120}, {"sell_below": 95, "buy_at": 90},
        {"review": TODAY}, {"share": 101},
    ):  # fmt: skip
        with pytest.raises(Refused):
            put(**wrong)


def test_a_price_or_the_day_is_reached() -> None:
    c = Case(TODAY, sell_below=80.0, sell_above=130.0, review=SOON)
    assert reached(c, 100, TODAY) == [] and reached(c, None, TODAY) == []
    assert len(reached(c, 80, TODAY)) == len(reached(c, 130, TODAY)) == 1
    assert len(reached(c, None, SOON)) == 1 and len(reached(c, 79, SOON)) == 2
