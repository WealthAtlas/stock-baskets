"""The database: HOME/baskets.db. Every change is one transaction, checked against all the basket's events before it is saved.

A split is kept with the closes it belongs to, once per stock and day, and put among a basket's events when they are read:
closes and splits always come from the same answer of Yahoo, so a split never looks like a crash.
"""

import sqlite3
from collections.abc import Iterator, Mapping
from contextlib import closing, contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from baskets.business.changes import Refused, check, missing_cash
from baskets.business.growth import Event, Kind

BACKUPS = 14
MARGIN = timedelta(days=10)  # closes from this long before the first event: that day may be a holiday

SCHEMA = """
CREATE TABLE IF NOT EXISTS baskets (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, country TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY, basket_id INTEGER NOT NULL REFERENCES baskets, day TEXT NOT NULL, goal TEXT NOT NULL, note TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, basket_id INTEGER NOT NULL REFERENCES baskets, day TEXT NOT NULL, kind TEXT NOT NULL,
  amount REAL NOT NULL, symbol TEXT NOT NULL, quantity REAL NOT NULL, note TEXT NOT NULL,
  for_buy INTEGER REFERENCES events ON DELETE CASCADE);  -- money that came in by itself, to pay for this buy
CREATE TABLE IF NOT EXISTS stocks (
  basket_id INTEGER NOT NULL REFERENCES baskets, symbol TEXT NOT NULL, name TEXT NOT NULL, sector TEXT NOT NULL,
  reason TEXT NOT NULL, sell_condition TEXT NOT NULL, sell_below REAL, sell_above REAL, review_date TEXT,
  PRIMARY KEY (basket_id, symbol));
CREATE TABLE IF NOT EXISTS closes (symbol TEXT, day TEXT, close REAL NOT NULL, PRIMARY KEY (symbol, day)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS splits (id INTEGER PRIMARY KEY, symbol TEXT, day TEXT, ratio REAL NOT NULL, UNIQUE (symbol, day));
CREATE TABLE IF NOT EXISTS fetched (symbol TEXT PRIMARY KEY, since TEXT NOT NULL, at TEXT NOT NULL);
"""


@dataclass(frozen=True)
class Stock:
    """Why a stock is in a basket, and what would make the user sell it."""

    symbol: str
    name: str = ""
    sector: str = ""
    reason: str = ""
    sell_condition: str = ""
    sell_below: float | None = None
    sell_above: float | None = None
    review_date: date | None = None


class Store:
    def __init__(self, home: Path) -> None:
        self.home, self.file = home, home / "baskets.db"
        home.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.file)) as c:
            c.execute("PRAGMA journal_mode = WAL")
            c.executescript(SCHEMA)

    @contextmanager
    def _open(self, write: bool = False) -> Iterator[sqlite3.Connection]:
        """One transaction: all of it is saved, or nothing when anything raises."""
        if write:
            self.backup()
        with closing(sqlite3.connect(self.file, timeout=10, isolation_level=None)) as c:
            c.row_factory = sqlite3.Row
            c.execute("PRAGMA foreign_keys = ON")
            c.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            try:
                yield c
            except BaseException:
                c.execute("ROLLBACK")
                raise
            c.execute("COMMIT")

    def backup(self) -> None:
        """One copy a day, made before the day's first change. The last BACKUPS are kept."""
        folder = self.home / "backups"
        copy = folder / f"baskets-{datetime.now().astimezone().date()}.db"
        if copy.exists():
            return
        folder.mkdir(exist_ok=True)
        part = copy.with_suffix(".part")
        with closing(sqlite3.connect(self.file)) as c, closing(sqlite3.connect(part)) as out:
            c.backup(out)
        part.replace(copy)
        for old in sorted(folder.glob("baskets-*.db"))[:-BACKUPS]:
            old.unlink()

    # --- baskets

    def baskets(self) -> list[dict[str, Any]]:
        with self._open() as c:
            return [dict(r) for r in c.execute(f"{_BASKET} ORDER BY b.id")]

    def basket(self, basket_id: int) -> dict[str, Any] | None:
        with self._open() as c:
            r = c.execute(f"{_BASKET} WHERE b.id = ?", (basket_id,)).fetchone()
            return dict(r) if r else None

    def create(self, name: str, country: str, goal: str, today: date) -> int:
        with self._open(write=True) as c:
            i = c.execute(
                "INSERT INTO baskets (name, country) VALUES (?, ?)", (_named(name), country)
            ).lastrowid
            assert i
            c.execute(_GOAL, (i, str(today), goal.strip(), ""))
            return i

    def change(self, basket_id: int, name: str, goal: str, note: str, today: date) -> None:
        """A new goal is added to the earlier ones, with why it changed."""
        with self._open(write=True) as c:
            c.execute("UPDATE baskets SET name = ? WHERE id = ?", (_named(name), basket_id))
            now = c.execute(f"{_BASKET} WHERE b.id = ?", (basket_id,)).fetchone()
            if now["goal"] != goal.strip():
                c.execute(_GOAL, (basket_id, str(today), goal.strip(), note.strip()))

    def goals(self, basket_id: int) -> list[dict[str, Any]]:
        """Every version, the first one first."""
        with self._open() as c:
            return [
                dict(r)
                for r in c.execute("SELECT * FROM goals WHERE basket_id = ? ORDER BY id", (basket_id,))
            ]

    # --- events

    def events(self, basket_id: int) -> list[Event]:
        """All events, with the splits of every stock from the day it was first bought. A split's id is below 0."""
        with self._open() as c:
            return _events(c, basket_id)

    def record_buy(
        self,
        basket_id: int,
        day: date,
        symbol: str,
        quantity: float,
        amount: float,
        note: str,
        today: date,
        stock: Stock | None = None,
    ) -> int:
        """Saves the buy, the money that was missing for it, and `stock` when it is given."""
        with self._open(write=True) as c:
            i = _insert(c, basket_id, Event(0, day, "buy", amount, symbol, quantity, note))
            if stock:
                _put_stock(c, basket_id, stock)
            _pay(c, basket_id, i)
            check(_events(c, basket_id), today)
            return i

    def record(
        self,
        basket_id: int,
        kind: Kind,
        day: date,
        amount: float,
        today: date,
        symbol: str = "",
        quantity: float = 0,
        note: str = "",
    ) -> int:
        """Any event but a buy."""
        if kind in ("buy", "split"):
            raise ValueError(kind)
        with self._open(write=True) as c:
            i = _insert(c, basket_id, Event(0, day, kind, amount, symbol, quantity, note))
            check(_events(c, basket_id), today)
            return i

    def edit(
        self, basket_id: int, event_id: int, day: date, quantity: float, amount: float, note: str, today: date
    ) -> None:
        """Corrects a mistake. A corrected buy brings in the money it needs now, not what it needed before."""
        with self._open(write=True) as c:
            old = _one(c, basket_id, event_id)
            c.execute(
                "UPDATE events SET day = ?, quantity = ?, amount = ?, note = ?, for_buy = NULL WHERE id = ?",
                (str(day), quantity, amount, note.strip(), event_id),
            )
            if old.kind == "buy":
                _pay(c, basket_id, event_id)
            check(_events(c, basket_id), today)

    def delete(self, basket_id: int, event_id: int, today: date) -> None:
        """Takes the event out, and the money that had come in by itself to pay for it."""
        with self._open(write=True) as c:
            _one(c, basket_id, event_id)
            c.execute("DELETE FROM events WHERE id = ?", (event_id,))
            check(_events(c, basket_id), today)

    # --- stocks

    def stocks(self, basket_id: int) -> dict[str, Stock]:
        with self._open() as c:
            rows = c.execute("SELECT * FROM stocks WHERE basket_id = ?", (basket_id,)).fetchall()
        out = {}
        for r in rows:
            x = {k: r[k] for k in r.keys() if k != "basket_id"}
            x["review_date"] = _day(x["review_date"])
            out[r["symbol"]] = Stock(**x)
        return out

    def put_stock(self, basket_id: int, stock: Stock) -> None:
        with self._open(write=True) as c:
            _put_stock(c, basket_id, stock)

    # --- prices

    def wanted(self) -> dict[str, date]:
        """Every stock ever bought, and from which day its closes are needed. Without the indexes."""
        with self._open() as c:
            rows = c.execute("SELECT symbol, min(day) AS day FROM events WHERE kind = 'buy' GROUP BY symbol")
            return {r["symbol"]: date.fromisoformat(r["day"]) - MARGIN for r in rows}

    def first_days(self) -> dict[str, date]:
        """By country: the day from which its index is needed."""
        with self._open() as c:
            rows = c.execute(
                "SELECT country, min(day) AS day FROM events JOIN baskets b ON b.id = basket_id GROUP BY country"
            )
            return {r["country"]: date.fromisoformat(r["day"]) - MARGIN for r in rows}

    def save_prices(
        self, symbol: str, since: date, closes: Mapping[date, float], splits: Mapping[date, float]
    ) -> None:
        """Puts one answer of Yahoo in the place of the one before: after a split, all the earlier closes are different."""
        with self._open(write=True) as c:
            for table in ("closes", "splits"):
                c.execute(f"DELETE FROM {table} WHERE symbol = ?", (symbol,))
            c.executemany(
                "INSERT INTO closes VALUES (?, ?, ?)", [(symbol, str(d), x) for d, x in closes.items()]
            )
            c.executemany(
                "INSERT INTO splits (symbol, day, ratio) VALUES (?, ?, ?)",
                [(symbol, str(d), x) for d, x in splits.items()],
            )
            now = datetime.now(UTC).isoformat(timespec="seconds")
            c.execute("INSERT OR REPLACE INTO fetched VALUES (?, ?, ?)", (symbol, str(since), now))

    def closes(self, needed: Mapping[str, date]) -> dict[str, dict[date, float]]:
        """The saved closes of each stock. None at all when they start after the day needed: a split before them would be missed."""
        out: dict[str, dict[date, float]] = {}
        with self._open() as c:
            for symbol, day in needed.items():
                got = c.execute("SELECT since FROM fetched WHERE symbol = ?", (symbol,)).fetchone()
                if got and got["since"] <= str(day):
                    rows = c.execute("SELECT day, close FROM closes WHERE symbol = ?", (symbol,))
                    out[symbol] = {date.fromisoformat(r["day"]): r["close"] for r in rows}
        return out

    def fetched(self) -> dict[str, str]:
        """When each stock's closes last came in."""
        with self._open() as c:
            return {r["symbol"]: r["at"] for r in c.execute("SELECT symbol, at FROM fetched")}


_BASKET = """SELECT b.id, b.name, b.country, g.goal FROM baskets b
  JOIN goals g ON g.id = (SELECT max(id) FROM goals WHERE basket_id = b.id)"""
_GOAL = "INSERT INTO goals (basket_id, day, goal, note) VALUES (?, ?, ?, ?)"


def _named(name: str) -> str:
    if not name.strip():
        raise Refused("The basket needs a name")
    return name.strip()


def _day(x: str | None) -> date | None:
    return date.fromisoformat(x) if x else None


def _events(c: sqlite3.Connection, basket_id: int) -> list[Event]:
    rows = c.execute("SELECT * FROM events WHERE basket_id = ? ORDER BY id", (basket_id,)).fetchall()
    splits = c.execute(
        """SELECT s.* FROM splits s JOIN (SELECT symbol, min(day) AS day FROM events WHERE basket_id = ? AND kind = 'buy' GROUP BY symbol) f
           ON f.symbol = s.symbol WHERE s.day > f.day ORDER BY s.day""",
        (basket_id,),
    )
    return [
        Event(
            r["id"],
            date.fromisoformat(r["day"]),
            r["kind"],
            r["amount"],
            r["symbol"],
            r["quantity"],
            r["note"],
        )
        for r in rows
    ] + [Event(-s["id"], date.fromisoformat(s["day"]), "split", 0, s["symbol"], s["ratio"]) for s in splits]


def _one(c: sqlite3.Connection, basket_id: int, event_id: int) -> Event:
    found = next((e for e in _events(c, basket_id) if e.id == event_id and e.kind != "split"), None)
    if not found:
        raise Refused("There is no such entry to change")
    return found


def _insert(c: sqlite3.Connection, basket_id: int, e: Event, for_buy: int | None = None) -> int:
    row = (basket_id, str(e.day), e.kind, e.amount, e.symbol, e.quantity, e.note.strip(), for_buy)
    i = c.execute(
        "INSERT INTO events (basket_id, day, kind, amount, symbol, quantity, note, for_buy) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        row,
    ).lastrowid
    assert i
    return i


def _pay(c: sqlite3.Connection, basket_id: int, buy_id: int) -> None:
    """The money that comes in by itself for this buy, in the place of what came in for it before."""
    c.execute("DELETE FROM events WHERE for_buy = ?", (buy_id,))
    buy = _one(c, basket_id, buy_id)
    if missing := missing_cash(_events(c, basket_id), buy):
        _insert(
            c,
            basket_id,
            replace(buy, kind="money_in", amount=missing, symbol="", quantity=0, note=""),
            buy_id,
        )


def _put_stock(c: sqlite3.Connection, basket_id: int, s: Stock) -> None:
    review = str(s.review_date) if s.review_date else None
    c.execute(
        "INSERT OR REPLACE INTO stocks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            basket_id,
            s.symbol,
            s.name,
            s.sector,
            s.reason.strip(),
            s.sell_condition.strip(),
            s.sell_below,
            s.sell_above,
            review,
        ),
    )
