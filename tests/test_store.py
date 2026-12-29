import sqlite3
from datetime import date, timedelta
from pathlib import Path

import pytest

from baskets.business.changes import Refused
from baskets.business.growth import cash, positions
from baskets.technical import store as store_module
from baskets.technical.store import Stock, Store

MON = date(2026, 3, 2)
TUE, WED = MON + timedelta(1), MON + timedelta(2)


@pytest.fixture
def s(tmp_path: Path) -> Store:
    s = Store(tmp_path)
    assert s.create("Exporters", "in", "Win export orders", MON) == 1
    return s


def kinds(s: Store) -> list[tuple[str, float]]:
    return [(e.kind, e.amount) for e in s.events(1)]


def buy(s: Store, day: date = MON, quantity: float = 5, amount: float = 500) -> int:
    return s.record_buy(1, day, "A", quantity, amount, "", WED)


def test_a_buy_brings_in_only_the_money_that_is_missing(s: Store) -> None:
    s.record(1, "money_in", MON, 200, WED)
    buy(s)
    assert sorted(kinds(s)) == [("buy", 500), ("money_in", 200), ("money_in", 300)]
    assert cash(s.events(1)) == 0


def test_a_buy_does_not_use_cash_that_a_later_event_spent(s: Store) -> None:
    s.record(1, "money_in", MON, 500, WED)
    s.record(1, "money_out", WED, 400, WED)
    buy(s, TUE, amount=300)
    assert ("money_in", 200) in kinds(s)
    assert cash(s.events(1)) == 0


def test_correcting_a_buy_corrects_the_money_that_came_with_it(s: Store) -> None:
    i = buy(s, amount=5000)
    s.edit(1, i, TUE, 5, 500, "typed a 0 too many", WED)
    assert sorted(kinds(s)) == [("buy", 500), ("money_in", 500)]
    assert {e.day for e in s.events(1)} == {TUE}
    s.delete(1, i, WED)
    assert kinds(s) == []


def test_a_failure_halfway_saves_nothing(s: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(*_: object) -> None:
        raise sqlite3.OperationalError("disk full")

    monkeypatch.setattr(store_module, "_pay", fail)
    with pytest.raises(sqlite3.OperationalError):
        s.record_buy(1, MON, "A", 5, 500, "", WED, Stock("A", reason="cheap"))
    assert kinds(s) == [] and s.stocks(1) == {}


def test_what_could_not_have_happened_is_refused(s: Store) -> None:
    buy(s)
    before = s.events(1)
    for reason, change in {
        "only 5 held": lambda: s.record(1, "sell", TUE, 600, WED, "A", 6),
        "only 0 held": lambda: s.record(1, "sell", MON - timedelta(1), 100, WED, "A", 1),
        "1.00 taken out, but only 0.00 cash": lambda: s.record(1, "money_out", TUE, 1, WED),
        "in the future": lambda: buy(s, WED + timedelta(1)),
        "quantity must": lambda: buy(s, quantity=0),
        "quantity must be": lambda: s.record(1, "sell", TUE, 5, WED, "A", -1),
        "amount must": lambda: buy(s, amount=0),
        "amount must be": lambda: s.record(1, "money_in", TUE, -5, WED),
        "not bought by then": lambda: s.record(1, "dividend", TUE, 5, WED, "B"),
        "no such entry": lambda: s.delete(1, 99, WED),
        "needs a name": lambda: s.create(" ", "in", "", MON),
    }.items():
        with pytest.raises(Refused, match=reason):
            change()
    assert s.events(1) == before


def test_a_correction_may_not_make_a_later_event_impossible(s: Store) -> None:
    i = buy(s)
    sale = s.record(1, "sell", TUE, 600, WED, "A", 5)
    s.record(1, "money_out", WED, 600, WED)
    for change in (
        lambda: s.delete(1, i, WED),
        lambda: s.edit(1, i, MON, 4, 400, "", WED),
        lambda: s.edit(1, i, WED, 5, 500, "", WED),
        lambda: s.edit(1, sale, TUE, 5, 599, "", WED),
        lambda: s.delete(1, sale, WED),
    ):
        with pytest.raises(Refused):
            change()
    assert cash(s.events(1)) == 0


def test_a_dividend_may_come_before_or_after_the_sale(s: Store) -> None:
    buy(s)
    s.record(1, "dividend", TUE, 5, WED, "A")
    s.record(1, "sell", TUE, 600, WED, "A", 5)
    s.record(1, "dividend", WED, 10, WED, "A")
    assert cash(s.events(1)) == 615


def test_money_already_spent_can_not_be_taken_back(s: Store) -> None:
    i = s.record(1, "money_in", MON, 500, WED)
    buy(s)
    with pytest.raises(Refused, match="500.00 spent, but only 400.00 cash"):
        s.edit(1, i, MON, 0, 400, "", WED)


def test_an_event_of_another_basket_is_out_of_reach(s: Store) -> None:
    i = buy(s)
    other = s.create("Other", "us", "", MON)
    with pytest.raises(Refused):
        s.delete(other, i, WED)


def test_a_split_reaches_every_basket_once(s: Store) -> None:
    buy(s, quantity=10, amount=1000)
    for _ in range(2):  # fetched again
        s.save_prices("A", MON - store_module.MARGIN, {MON: 50, TUE: 50}, {MON: 3, TUE: 2})
    events = s.events(1)
    assert [e.quantity for e in events if e.kind == "split"] == [
        2
    ]  # the one on the day of the buy was before it
    (p,) = positions(events, s.closes({"A": MON}), WED)
    assert (p.quantity, p.value) == (20, 1000)
    s.record(1, "sell", TUE, 900, WED, "A", 18)
    with pytest.raises(Refused, match="no such entry"):
        s.delete(1, next(e.id for e in events if e.kind == "split"), WED)


def test_closes_that_start_too_late_are_unknown(s: Store) -> None:
    s.save_prices("A", TUE, {TUE: 50}, {})
    assert s.closes({"A": MON}) == {}
    assert s.closes({"A": TUE}) == {"A": {TUE: 50}}


def test_new_closes_replace_the_old_ones(s: Store) -> None:
    s.save_prices("A", MON, {MON: 100, TUE: 100}, {})
    s.save_prices("A", MON, {MON: 50, WED: 51}, {WED: 2})
    assert s.closes({"A": MON}) == {"A": {MON: 50, WED: 51}}


def test_an_earlier_goal_is_kept_with_why_it_changed(s: Store) -> None:
    s.change(1, "Exporters", "Win export orders", "no change", TUE)
    s.change(1, "Exporters 2", "Low debt", "Orders dried up", TUE)
    assert [(g["goal"], g["note"]) for g in s.goals(1)] == [
        ("Win export orders", ""),
        ("Low debt", "Orders dried up"),
    ]
    assert s.baskets() == [{"id": 1, "name": "Exporters 2", "country": "in", "goal": "Low debt"}]


def test_a_stock_keeps_its_plan(s: Store) -> None:
    plan = Stock("A", "A Ltd", "Energy", "Orders doubled", "Orders fall", 80, None, WED)
    s.record_buy(1, MON, "A", 5, 500, "", WED, plan)
    buy(s, TUE)
    assert s.stocks(1) == {"A": plan}


def test_one_backup_a_day_and_the_last_14_kept(s: Store) -> None:
    folder = s.home / "backups"
    for f in folder.glob("*"):
        f.unlink()
    for i in range(20):
        (folder / f"baskets-2026-01-{i + 1:02}.db").touch()
    buy(s)
    buy(s)
    copies = sorted(folder.glob("*"))
    assert len(copies) == 14
    with sqlite3.connect(copies[-1]) as c:  # as it was before today's first change
        assert c.execute("SELECT count(*) FROM baskets").fetchone() == (1,)
        assert c.execute("SELECT count(*) FROM events").fetchone() == (0,)
