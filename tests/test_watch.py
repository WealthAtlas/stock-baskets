from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest

from baskets.business.alerts import Alert, compare
from baskets.business.case import Case
from baskets.technical import watch
from baskets.technical.config import currencies, markets
from baskets.technical.store import Asset, Source, Store

TODAY = currencies()["GBP"].today()
START = TODAY - timedelta(days=9)
NOW = datetime.now(UTC)


@pytest.fixture
def phone(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    sent: list[Any] = []
    monkeypatch.setattr(watch, "send", lambda *x: sent.append(x))
    monkeypatch.setattr(watch, "due", lambda *_: True)
    return sent


@pytest.fixture
def store(tmp_path: Path) -> Store:
    """10 shares of A at 100, a tenth of the basket."""
    s = Store(tmp_path)
    s.create("Movers", "GBP", "", START)
    s.record(1, "money_in", START, 10_000, TODAY)
    s.record_buy(1, START, "A", 10, 1000, "Secret note", TODAY, new=Asset("A", "Alpha", script="x"))
    s.save_cases(1, {"A": case()})
    price(s, 100)
    watch.turn(s, True)
    return s


def case(**more: Any) -> Case:
    known = {"day": START, "verdict": "stands", "summary": "Fine", "share": 10.0, "sell_below": 80.0}
    return Case(**{**known, **more})


def source(symbol: str = "A") -> Source:
    return Source(1, symbol, "x", "GBP", START, START, None)


def price(s: Store, x: float, splits: dict[date, float] | None = None, day: date = TODAY) -> None:
    s.save_prices(source(), START, {day: x}, splits or {}, day)


def test_each_cause_is_told_once(store: Store, phone: list[Any]) -> None:
    watch.check(store)
    assert store.alerts(1) == [] and phone == []
    for x in (79, 78, 90, 79):  # to and fro over the line on one day
        price(store, x)
        watch.check(store)
    (a,) = store.alerts(1)
    assert (a.cause, a.verdict, a.gone) == ("sell_below", "look", None) and a.sent
    ((_, title, text),) = phone
    assert title == "Movers" and text == "Look closer: Alpha. It is under its sell price"
    price(store, 130)
    watch.check(store)
    assert store.alerts(1)[0].gone == TODAY and len(phone) == 1


def test_one_that_comes_back_on_a_later_day_is_told_again() -> None:
    x = Alert("A", "target", "look", "It reached its target")
    old = Alert("A", "target", "look", "", id=4, gone=TODAY - timedelta(days=1), sent="x")
    key = {("A", "target"): x}
    assert compare([old], key, [], TODAY) == ([x], [], [])
    assert compare([Alert("A", "target", "look", "", id=4, gone=TODAY)], key, [], TODAY) == ([], [4], [])
    still = Alert("A", "target", "look", "", id=4)
    assert compare([still], key, [], TODAY) == ([], [], [])
    assert compare([still], {}, [], TODAY) == ([], [], [4])
    assert compare([still], {}, ["A"], TODAY) == ([], [], [])  # its price is not known now


def test_no_price_sets_off_nothing_and_ends_nothing(store: Store, phone: list[Any]) -> None:
    store.record_buy(1, START, "B", 1, 10, "", TODAY, new=Asset("B", "Beta", script="x"))
    store.save_cases(1, {"B": case()})
    watch.check(store)
    assert store.alerts(1) == [] and phone == []
    price(store, 79)
    watch.check(store)
    assert [a.symbol for a in store.alerts(1)] == ["A"]
    store.upload(1, "A", {TODAY: None}, TODAY)
    watch.check(store)
    assert [a.gone for a in store.alerts(1)] == [None]


def test_a_split_is_no_crash(store: Store, phone: list[Any]) -> None:
    price(store, 50, {TODAY: 2.0})
    watch.check(store)
    assert store.alerts(1) == [] and phone == []


def test_what_failed_is_sent_at_the_next_look(
    store: Store, phone: list[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    def down(*_: Any) -> None:
        raise httpx.ConnectError("offline")

    price(store, 79)
    with monkeypatch.context() as m:
        m.setattr(watch, "send", down)
        watch.check(store)
    assert [a.sent for a in store.alerts(1)] == [None]
    watch.check(store)
    watch.check(store)
    assert len(phone) == 1 and store.alerts(1)[0].sent


def test_off_or_a_copy_sends_nothing(store: Store, phone: list[Any], tmp_path: Path) -> None:
    price(store, 79)
    copy = tmp_path / "copy"
    copy.mkdir()
    store.backup()
    next((tmp_path / "backups").glob("*.db")).rename(copy / "baskets.db")
    assert watch.topic(store) and not watch.topic(Store(copy))
    watch.turn(store, False)
    watch.check(store)
    assert len(store.alerts(1)) == 1 and phone == []
    price(store, 100)
    watch.check(store)
    watch.turn(store, True)
    watch.check(store)
    assert phone == []  # it was over before it could be sent


def test_a_source_that_fails_for_a_day_is_told(store: Store, phone: list[Any]) -> None:
    store.save_failure(source(), "down")
    watch.check(store)
    assert phone == []
    watch.check(store, NOW + timedelta(days=1, hours=1))
    assert [a.cause for a in store.alerts(1)] == ["no_prices"] and len(phone) == 1


def test_when_a_look_is_due() -> None:
    def at(*x: int) -> datetime:
        return datetime(2026, *x, tzinfo=UTC)

    london = [markets()["GBP"]]
    asked = [
        (at(12, 29, 7, 59), at(12, 28, 17, 1), False),  # before it opens
        (at(12, 29, 8, 0), at(12, 28, 17, 1), True),
        (at(12, 29, 17, 5), at(12, 29, 16, 40), True),  # once after the close
        (at(12, 29, 17, 40), at(12, 29, 17, 5), False),
        (at(12, 27, 12, 0), at(12, 25, 12, 0), True),  # slept through Friday's close
        (at(12, 27, 12, 0), at(12, 26, 12, 0), False),
    ]
    assert [watch.due(london, last, now) for now, last, _ in asked] == [x for *_, x in asked]
    assert watch.due([*london, markets()["USD"]], at(12, 29, 17, 5), at(12, 29, 20, 0))
    assert watch.due(london, None, at(12, 27, 3, 0))


def test_a_long_message_fits() -> None:
    many = [Alert(f"S{n}", "buy", "buy", "é" * 400) for n in range(20)]
    text = watch.message([*many, Alert("Z", "sell", "sell", "Fraud")], {})
    assert text.startswith("Sell: Z. Fraud") and len(text.encode()) < 4096 and "more in the app" in text
