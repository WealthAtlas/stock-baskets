import sqlite3
from datetime import date, timedelta
from pathlib import Path

import pytest

from baskets.business.changes import Refused, Short
from baskets.business.growth import cash, positions
from baskets.technical import store as store_module
from baskets.technical.store import Asset, Source, Store

MON = date(2026, 3, 2)
TUE, WED = MON + timedelta(1), MON + timedelta(2)


@pytest.fixture
def s(tmp_path: Path) -> Store:
    s = Store(tmp_path)
    assert s.create("Exporters", "INR", "Win export orders", MON) == 1
    s.add_asset(1, Asset("A", script="one"), MON)
    return s


def kinds(s: Store) -> list[tuple[str, float]]:
    return [(e.kind, e.amount) for e in s.events(1)]


def buy(s: Store, day: date = MON, quantity: float = 5, amount: float = 500, add: bool = True) -> int:
    return s.record_buy(1, day, "A", quantity, amount, "", WED, add)


def source(s: Store, symbol: str = "A") -> Source:
    return next(x for x in s.sources() if x.symbol == symbol)


def test_a_buy_beyond_the_cash_is_refused_until_the_user_agrees(s: Store) -> None:
    s.record(1, "money_in", MON, 200, WED)
    with pytest.raises(Short) as e:
        buy(s, add=False)
    assert e.value.missing == 300 and kinds(s) == [("money_in", 200)]
    with pytest.raises(Refused, match="in the future"):  # what is really wrong comes first
        buy(s, WED + timedelta(1), add=False)
    s.record(1, "money_in", MON, 300, WED)
    buy(s, add=False)
    assert cash(s.events(1)) == 0


def test_a_correction_does_not_add_more_capital_by_itself(s: Store) -> None:
    i = buy(s)
    with pytest.raises(Short) as e:
        s.edit(1, i, MON, 5, 600, "", WED)
    assert e.value.missing == 100 and ("buy", 500) in kinds(s)
    s.edit(1, i, MON, 5, 600, "", WED, add_capital=True)
    assert sorted(kinds(s)) == [("buy", 600), ("money_in", 600)]


def test_only_the_missing_capital_is_added(s: Store) -> None:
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
        buy(s)
    assert kinds(s) == []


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
        "a split|quantity must": lambda: s.record(1, "split", TUE, 0, WED, "A", 0),
        "Add it first": lambda: s.record_buy(1, MON, "B", 5, 500, "", WED, True),
        "already in this basket": lambda: s.add_asset(1, Asset("A"), MON),
        "is in the changelog": lambda: s.delete_asset(1, "A"),
        "day in the future": lambda: s.upload(1, "A", {WED + timedelta(1): 5}, WED),
        "no such entry": lambda: s.delete(1, 99, WED),
        "needs a name": lambda: s.create(" ", "INR", "", MON),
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
    other = s.create("Other", "USD", "", MON)
    with pytest.raises(Refused):
        s.delete(other, i, WED)


def test_a_split_of_the_script_is_an_event_unless_the_user_recorded_it(s: Store) -> None:
    buy(s, quantity=10, amount=1000)
    for _ in range(2):  # told twice
        s.save_prices(source(s), MON, {MON: 100, TUE: 50}, {TUE: 2}, WED)
    (p,) = positions(s.events(1), s.prices(1), WED)
    assert (p.quantity, p.value) == (20, 1000)
    with pytest.raises(Refused, match="no such entry"):
        s.delete(1, next(e.id for e in s.events(1) if e.kind == "split"), WED)
    with pytest.raises(Refused, match="already there"):
        s.record(1, "split", WED, 0, WED, "A", 2)


def test_a_split_recorded_by_hand_is_not_counted_again_when_the_script_tells_of_it(s: Store) -> None:
    buy(s, quantity=10, amount=1000)
    s.record(1, "split", TUE, 0, WED, "A", 2)
    s.save_prices(source(s), MON, {MON: 100, TUE: 50}, {WED: 2}, WED)
    (p,) = positions(s.events(1), s.prices(1), WED)
    assert (p.quantity, p.value) == (20, 1000)


def test_the_price_of_a_past_day_never_changes(s: Store) -> None:
    s.save_prices(source(s), MON, {MON: 100, TUE: 101}, {}, TUE)
    s.save_prices(source(s), MON, {MON: 50, TUE: 102, WED: 103}, {}, WED)
    assert s.prices(1) == {"A": {MON: 100, TUE: 102, WED: 103}}  # TUE was not over yet the first time


def test_an_uploaded_price_wins_over_the_script(s: Store) -> None:
    s.save_prices(source(s), MON, {MON: 100}, {}, WED)
    s.upload(1, "A", {MON: 99, TUE: 98}, WED)
    s.save_prices(source(s), MON, {MON: 1, TUE: 1, WED: 1}, {}, WED, again=True)
    assert s.prices(1) == {"A": {MON: 99, TUE: 98, WED: 1}}
    assert source(s).asked_from == MON
    s.upload(1, "A", {MON: None}, WED)
    assert MON not in s.prices(1)["A"] and source(s).asked_from is None  # so that the script fills it in


def test_fetching_again_replaces_what_a_wrong_script_gave(s: Store) -> None:
    s.save_prices(source(s), MON, {MON: 1, TUE: 1}, {TUE: 5}, WED)
    s.save_prices(source(s), MON, {MON: 100}, {}, WED, again=True)
    assert s.prices(1) == {"A": {MON: 100}} and s.events(1) == []


def test_what_is_asked_of_a_script(s: Store) -> None:
    x = source(s)
    assert (x.needed, x.asked_from, x.last, x.currency) == (MON - store_module.MARGIN, None, None, "INR")
    s.save_prices(x, MON, {MON: 100, WED: 100}, {}, WED)
    s.upload(1, "A", {TUE: 100}, WED)
    assert (source(s).asked_from, source(s).last) == (MON, MON)  # WED is not over, TUE is the user's
    buy(s, MON - timedelta(30))
    assert source(s).needed == MON - timedelta(30) - store_module.MARGIN
    assert source(s, "^CRSLDX INR").basket_id == 0
    s.change_asset(1, Asset("A", script="two"))
    assert source(s).asked_from is None and s.prices(1)["A"][MON] == 100
    s.save_prices(x, MON, {TUE - timedelta(9): 7}, {}, WED)  # the old script's answer comes too late
    assert TUE - timedelta(9) not in s.prices(1)["A"]


def test_a_failure_keeps_the_prices_and_their_age(s: Store) -> None:
    s.save_prices(source(s), MON, {MON: 100}, {}, WED)
    at = s.fetches(1)["A"]["at"]
    s.save_failure(source(s), "no answer")
    assert at and s.fetches(1)["A"] == {"at": at, "error": "no answer"}
    assert s.prices(1) == {"A": {MON: 100}}
    s.save_prices(source(s), MON, {MON: 100}, {}, WED)
    assert s.fetches(1)["A"]["error"] == ""


def test_an_earlier_bio_is_kept_with_why_it_changed(s: Store) -> None:
    s.change(1, "Exporters", "Win export orders", "no change", TUE)
    s.change(1, "Exporters 2", "Low debt", "Orders dried up", TUE)
    assert [(g["bio"], g["note"]) for g in s.bios(1)] == [
        ("Win export orders", ""),
        ("Low debt", "Orders dried up"),
    ]
    (b,) = s.baskets()
    assert (b["name"], b["bio"], b["markets"], b["indexes"]) == (
        "Exporters 2",
        "Low debt",
        ["INR"],
        [{"symbol": "^CRSLDX", "name": "Nifty 500"}],
    )


def test_an_asset_can_go_before_it_is_bought(s: Store) -> None:
    b = Asset("B", "B Ltd", "Fund", "x")
    s.add_asset(1, b, MON)
    assert s.assets(1)["B"] == b
    s.upload(1, "B", {MON: 5}, WED)
    s.delete_asset(1, "B")
    assert list(s.assets(1)) == ["A"] and s.prices(1) == {}


VERSION_0 = """
CREATE TABLE baskets (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, country TEXT NOT NULL);
CREATE TABLE goals (
  id INTEGER PRIMARY KEY, basket_id INTEGER NOT NULL REFERENCES baskets, day TEXT NOT NULL, goal TEXT NOT NULL, note TEXT NOT NULL);
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, basket_id INTEGER NOT NULL REFERENCES baskets, day TEXT NOT NULL, kind TEXT NOT NULL,
  amount REAL NOT NULL, symbol TEXT NOT NULL, quantity REAL NOT NULL, note TEXT NOT NULL,
  for_buy INTEGER REFERENCES events ON DELETE CASCADE);  -- money that came in by itself, to pay for this buy
CREATE TABLE stocks (
  basket_id INTEGER NOT NULL REFERENCES baskets, symbol TEXT NOT NULL, name TEXT NOT NULL, sector TEXT NOT NULL,
  reason TEXT NOT NULL, sell_condition TEXT NOT NULL, sell_below REAL, sell_above REAL, review_date TEXT,
  PRIMARY KEY (basket_id, symbol));
CREATE TABLE closes (symbol TEXT, day TEXT, close REAL NOT NULL, PRIMARY KEY (symbol, day)) WITHOUT ROWID;
CREATE TABLE splits (id INTEGER PRIMARY KEY, symbol TEXT, day TEXT, ratio REAL NOT NULL, UNIQUE (symbol, day));
CREATE TABLE fetched (symbol TEXT PRIMARY KEY, since TEXT NOT NULL, at TEXT NOT NULL);
INSERT INTO baskets VALUES (1, 'Exporters', 'in'), (2, 'AI', 'us');
INSERT INTO goals VALUES (1, 1, '2026-03-02', 'Orders', ''), (2, 1, '2026-03-03', 'Low debt', 'why'), (3, 2, '2026-03-02', '', '');
INSERT INTO events VALUES (1, 1, '2026-03-02', 'buy', 500, 'M&M.NS', 5, 'cheap', NULL), (2, 1, '2026-03-02', 'money_in', 500, '', 0, '', 1);
INSERT INTO stocks VALUES (1, 'M&M.NS', 'Mahindra', 'Cars', 'Orders', 'Debt', 80, NULL, '2026-06-01');
INSERT INTO closes VALUES ('M&M.NS', '2026-03-02', 50);
INSERT INTO splits VALUES (1, 'M&M.NS', '2026-03-03', 2);
"""


def test_the_data_of_the_first_version_is_kept(tmp_path: Path) -> None:
    with sqlite3.connect(tmp_path / "baskets.db") as c:
        c.executescript(VERSION_0)
    s = Store(tmp_path)
    assert [(b["currency"], b["bio"]) for b in s.baskets()] == [("INR", "Low debt"), ("USD", "")]
    assert [g["bio"] for g in s.bios(1)] == ["Orders", "Low debt"]
    assert [(e.kind, e.amount, e.symbol, e.quantity) for e in s.events(1)] == [
        ("buy", 500, "M&M.NS", 5),
        ("money_in", 500, "", 0),
    ]
    a = s.assets(1)["M&M.NS"]
    assert (a.name, a.kind) == ("Mahindra", "Stock")
    # the plan of a stock, which is no longer kept apart
    assert s.events(1)[0].note == "cheap. Orders. Sell when: Debt. Sell below 80. Review on 2026-06-01"
    assert "const SYMBOL = 'M&M.NS'" in a.script
    assert s.prices(1) == {}  # adjusted for splits, so not what was paid that day: fetched again
    s.delete(1, 1, WED)  # the capital that came with the buy still belongs to it
    assert s.events(1) == []
    with sqlite3.connect(tmp_path / "before-version-6.db") as c:
        assert c.execute("SELECT close FROM closes").fetchall() == [(50,)]
    assert [b["id"] for b in Store(tmp_path).baskets()] == [1, 2]  # opened again: nothing more to do


def test_the_first_tables_of_version_1_lose_the_plan_columns(tmp_path: Path) -> None:
    s = Store(tmp_path)
    s.create("Cars", "INR", "Electric", date(2026, 12, 29))
    s.add_asset(1, Asset("A", "Alpha", script="x"), date(2026, 12, 29))
    s.add_asset(1, Asset("B"), date(2026, 12, 29))
    s.record(1, "money_in", date(2026, 12, 29), 500, date(2026, 12, 29))
    s.record_buy(1, date(2026, 12, 29), "A", 5, 500, "Cheap", date(2026, 12, 29))
    with sqlite3.connect(s.file) as c:  # as the build of 29 December 2026 made them
        c.executescript("""
          ALTER TABLE assets RENAME TO x;
          CREATE TABLE assets (
            basket_id INTEGER NOT NULL REFERENCES baskets, symbol TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, script TEXT NOT NULL,
            reason TEXT NOT NULL, sell_condition TEXT NOT NULL, sell_below REAL, sell_above REAL, review_date TEXT, added TEXT NOT NULL,
            PRIMARY KEY (basket_id, symbol));
          INSERT INTO assets SELECT basket_id, symbol, name, kind, script, 'Orders', '', 80.0, NULL, NULL, added FROM x;
          DROP TABLE x; DROP TABLE rules; DROP TABLE scans; DROP TABLE compared;
          PRAGMA user_version = 1;""")
    with pytest.raises(TypeError):
        s.assets(1)  # what broke the basket's page
    s = Store(tmp_path)
    assert s.assets(1) == {"A": Asset("A", "Alpha", script="x"), "B": Asset("B")}
    assert [e.note for e in s.events(1) if e.kind == "buy"] == ["Cheap. Orders. Sell below 80"]
    s.add_asset(1, Asset("C"), date(2026, 12, 29))
    assert s.rules(1) is None and s.last_scan(1) is None
    with sqlite3.connect(tmp_path / "before-version-6.db") as c:
        assert c.execute("SELECT reason FROM assets").fetchall() == [("Orders",), ("Orders",)]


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


def test_the_prices_of_an_index_move_to_its_own_symbol(tmp_path: Path) -> None:
    s = Store(tmp_path)
    s.create("Cars", "INR", "", MON)
    with sqlite3.connect(s.file) as c:
        c.execute("INSERT INTO prices VALUES (0, 'INR', '2026-12-28', 100, 1, 0)")
        c.execute("INSERT INTO fetches VALUES (0, 'INR', '2026-12-01', NULL, '')")
        c.execute("DROP TABLE compared")
        c.execute("PRAGMA user_version = 3")
    s = Store(tmp_path)
    assert s.prices(0) == {"^CRSLDX INR": {date(2026, 12, 28): 100}} and list(s.fetches(0)) == ["^CRSLDX INR"]


def test_baskets_keep_their_market_and_index_when_these_become_a_choice(tmp_path: Path) -> None:
    s = Store(tmp_path)
    for name, currency in (("Cars", "INR"), ("UK", "GBP")):
        s.create(name, currency, "", MON)
    with sqlite3.connect(s.file) as c:  # as version 4 had it
        c.execute("ALTER TABLE baskets DROP COLUMN markets")
        c.execute("DROP TABLE compared")
        c.execute(
            """INSERT INTO settings VALUES ('index', '{"INR": "^NSEI", "GBP": "^FTAS"}'), ('model', '"m"')"""
        )
        c.execute(
            "INSERT INTO prices VALUES (0, '^NSEI', '2026-12-28', 100, 1, 0), (0, '^FTAS', '2026-12-28', 5, 1, 0)"
        )
        c.execute("PRAGMA user_version = 4")
    s = Store(tmp_path)
    assert [(b["markets"], b["indexes"]) for b in s.baskets()] == [
        (["INR"], [{"symbol": "^NSEI", "name": "Nifty 50"}]),
        (["GBP"], [{"symbol": "^FTAS", "name": "FTSE All-Share"}]),
    ]
    day = date(2026, 12, 28)
    assert s.prices(0) == {"^NSEI INR": {day: 100}, "^FTAS GBP": {day: 5}} and s.settings() == {"model": "m"}


def test_the_chosen_index_and_its_prices_stay_when_there_can_be_several(tmp_path: Path) -> None:
    s = Store(tmp_path)
    s.create("ISA", "GBP", "", MON, ["USD", "EUR"])
    with sqlite3.connect(s.file) as c:  # as version 5 had it
        c.execute("DROP TABLE compared")
        for column, value in (("index_symbol", "AAPL"), ("index_label", "Apple")):
            c.execute(f"ALTER TABLE baskets ADD COLUMN {column} TEXT NOT NULL DEFAULT '{value}'")
        c.execute("INSERT INTO prices VALUES (0, 'AAPL GBP', '2026-12-28', 100, 1, 0)")
        c.execute("PRAGMA user_version = 5")
    s = Store(tmp_path)
    (b,) = s.baskets()
    assert (b["markets"], b["indexes"]) == (["USD", "EUR"], [{"symbol": "AAPL", "name": "Apple"}])
    assert s.prices(0) == {"AAPL GBP": {date(2026, 12, 28): 100}}


def test_one_index_is_kept_apart_for_each_currency(s: Store) -> None:
    for currency in ("GBP", "USD", "GBP"):
        i = s.create(currency, currency, "", MON, ["USD"], [("AAPL", "Apple")])
        s.record(i, "money_in", MON, 5, WED)
    found = {x.symbol: x for x in s.sources() if not x.basket_id}
    assert sorted(found) == ["AAPL GBP", "AAPL USD"]
    assert "const TO = 'GBP'" in found["AAPL GBP"].script and "'AAPL'" in found["AAPL GBP"].script
