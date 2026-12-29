"""The database: HOME/baskets.db. Every change is one transaction, checked against all the basket's events before it is saved.

A price is kept as traded on its day. Once the day is over it never changes, except by the user's hand. A split that a script tells of is
kept with the prices and put among a basket's events when these are read; one that the user recorded is an event like any other.
"""

import json
import sqlite3
from collections.abc import Iterator, Mapping, Sequence
from contextlib import closing, contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from baskets.business.alerts import Alert
from baskets.business.case import Case, after_splits, from_json, to_json
from baskets.business.changes import CENT, Refused, Short, check, missing_cash
from baskets.business.growth import Event, Kind
from baskets.technical.config import currencies, index_script

BACKUPS = 14
MARGIN = timedelta(days=10)  # prices from this long before the first event: that day may be a holiday
NO_STRATEGY = {"text": "", "value": 1, "quality": 1, "growth": 1, "trend": 1}
SAME_SPLIT = timedelta(days=7)  # a script's split this close to one recorded by hand is the same one
VERSION = 8  # of the tables: raise it with every change to them, see _migrate

SCHEMA = """
CREATE TABLE IF NOT EXISTS baskets (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, currency TEXT NOT NULL,
  markets TEXT NOT NULL -- where it buys: the currencies of the markets, with commas
);
-- the indexes, stocks and funds that a basket is compared with, in the user's order, as Yahoo calls them
CREATE TABLE IF NOT EXISTS compared (
  basket_id INTEGER NOT NULL REFERENCES baskets, place INTEGER NOT NULL, symbol TEXT NOT NULL, label TEXT NOT NULL,
  PRIMARY KEY (basket_id, symbol));
CREATE TABLE IF NOT EXISTS bios (
  id INTEGER PRIMARY KEY, basket_id INTEGER NOT NULL REFERENCES baskets, day TEXT NOT NULL, bio TEXT NOT NULL, note TEXT NOT NULL);
-- how the basket decides: every version, as the bios
CREATE TABLE IF NOT EXISTS strategies (
  id INTEGER PRIMARY KEY, basket_id INTEGER NOT NULL REFERENCES baskets, day TEXT NOT NULL, strategy TEXT NOT NULL, note TEXT NOT NULL);
-- the case for a stock (business/case.py): every version, the last one counts
CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY, basket_id INTEGER NOT NULL REFERENCES baskets, symbol TEXT NOT NULL, content TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, basket_id INTEGER NOT NULL REFERENCES baskets, day TEXT NOT NULL, kind TEXT NOT NULL,
  amount REAL NOT NULL, symbol TEXT NOT NULL, quantity REAL NOT NULL, note TEXT NOT NULL,
  for_buy INTEGER REFERENCES events ON DELETE CASCADE -- capital that was added with this buy, to pay for it
);
CREATE TABLE IF NOT EXISTS assets (
  basket_id INTEGER NOT NULL REFERENCES baskets, symbol TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, script TEXT NOT NULL,
  added TEXT NOT NULL,
  PRIMARY KEY (basket_id, symbol));
-- basket 0 holds the indexes, each under its symbol and the currency its prices are converted to: see index_key
CREATE TABLE IF NOT EXISTS prices (
  basket_id INTEGER, symbol TEXT, day TEXT, price REAL NOT NULL, final INTEGER NOT NULL, by_hand INTEGER NOT NULL,
  PRIMARY KEY (basket_id, symbol, day)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS splits (
  id INTEGER PRIMARY KEY, basket_id INTEGER, symbol TEXT, day TEXT, ratio REAL NOT NULL, UNIQUE (basket_id, symbol, day));
CREATE TABLE IF NOT EXISTS rules (basket_id INTEGER PRIMARY KEY REFERENCES baskets, rules TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scans (id INTEGER PRIMARY KEY, basket_id INTEGER NOT NULL REFERENCES baskets, scan TEXT NOT NULL);
-- what Claude said of the whole basket without a scan (finder.analyze)
CREATE TABLE IF NOT EXISTS analyses (id INTEGER PRIMARY KEY, basket_id INTEGER NOT NULL REFERENCES baskets, analysis TEXT NOT NULL);
-- what the user is told, one row for each cause (business/alerts.py). gone: the day on which the cause was over; sent: to the phone
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY, basket_id INTEGER NOT NULL REFERENCES baskets, symbol TEXT NOT NULL, cause TEXT NOT NULL,
  verdict TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL, gone TEXT, sent TEXT);
-- each daily look at the news of a held stock (technical/news.py): Claude's answer, or why there is none after so many tries
CREATE TABLE IF NOT EXISTS news (
  basket_id INTEGER NOT NULL REFERENCES baskets, symbol TEXT NOT NULL, day TEXT NOT NULL, answer TEXT, error TEXT NOT NULL,
  tries INTEGER NOT NULL, PRIMARY KEY (basket_id, symbol, day));
-- when each basket was last looked at for alerts
CREATE TABLE IF NOT EXISTS watched (basket_id INTEGER PRIMARY KEY REFERENCES baskets, at TEXT NOT NULL);
-- only those that the user saved
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS fetches (
  basket_id INTEGER, symbol TEXT, asked_from TEXT, at TEXT, error TEXT NOT NULL, PRIMARY KEY (basket_id, symbol));
"""


@dataclass(frozen=True)
class Asset:
    """Something a basket can hold: and where its price comes from."""

    symbol: str  # the user's short code for it, unique in the basket
    name: str = ""
    kind: str = "Stock"
    script: str = ""  # JavaScript that gives the prices; "" when they are only uploaded


@dataclass(frozen=True)
class Source:
    """Prices to keep up to date: an asset's, or an index's (basket 0)."""

    basket_id: int
    symbol: str
    script: str
    currency: str
    needed: date  # the first day needed
    asked_from: date | None  # the first day ever asked for
    last: date | None  # the last past day with a price from the script


class Store:
    def __init__(self, home: Path) -> None:
        self.home, self.file = home, home / "baskets.db"
        home.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.file)) as c:
            c.execute("PRAGMA journal_mode = WAL")
        self._migrate()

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

    def _migrate(self) -> None:
        """Brings the tables of an earlier version up to date, all or nothing, after a copy that is never deleted."""
        with closing(sqlite3.connect(self.file, timeout=10, isolation_level=None)) as c:
            c.row_factory = sqlite3.Row
            version = c.execute("PRAGMA user_version").fetchone()[0]
            if version > VERSION:
                raise RuntimeError(f"{self.file} was written by a newer version of this app")
            new = not c.execute("SELECT 1 FROM sqlite_master WHERE name = 'baskets'").fetchone()
            if version < VERSION and not new:
                with closing(sqlite3.connect(self.home / f"before-version-{VERSION}.db")) as copy:
                    c.backup(copy)
                c.execute("BEGIN IMMEDIATE")
                try:
                    if version == 0:
                        _to_version_1(c)
                    _to_version_2(c)
                    _to_version_4(c)
                    if version < 5:
                        _to_version_5(c)  # it sets the markets and the index, which were chosen since
                    if version < 6:
                        _to_version_6(c)
                    c.execute(f"PRAGMA user_version = {VERSION}")
                except BaseException:
                    c.execute("ROLLBACK")
                    raise
                c.execute("COMMIT")
            c.executescript(SCHEMA)
            c.execute(f"PRAGMA user_version = {VERSION}")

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
            return [_basket(c, r) for r in c.execute(f"{_BASKET} ORDER BY b.id").fetchall()]

    def basket(self, basket_id: int) -> dict[str, Any] | None:
        with self._open() as c:
            r = c.execute(f"{_BASKET} WHERE b.id = ?", (basket_id,)).fetchone()
            return _basket(c, r) if r else None

    def create(
        self,
        name: str,
        currency: str,
        bio: str,
        today: date,
        markets: Sequence[str] = (),
        indexes: Sequence[tuple[str, str]] | None = None,
    ) -> int:
        """`indexes` are Yahoo's symbols with a name; [] for none. Without markets or indexes: what the currency starts with."""
        home = currencies()[currency]
        with self._open(write=True) as c:
            i = c.execute(
                "INSERT INTO baskets (name, currency, markets) VALUES (?, ?, ?)",
                (_named(name), currency, ",".join(markets or home.start_with)),
            ).lastrowid
            assert i
            _compare(c, i, list(home.indexes.items())[:1] if indexes is None else indexes)
            c.execute(_BIO, (i, str(today), bio.strip(), ""))
            return i

    def change(
        self,
        basket_id: int,
        name: str,
        bio: str,
        note: str,
        today: date,
        markets: Sequence[str] = (),
        indexes: Sequence[tuple[str, str]] | None = None,
    ) -> None:
        """A new bio is added to the earlier ones, with why it changed. Markets and indexes stay when they are not given."""
        with self._open(write=True) as c:
            c.execute("UPDATE baskets SET name = ? WHERE id = ?", (_named(name), basket_id))
            if markets:
                c.execute("UPDATE baskets SET markets = ? WHERE id = ?", (",".join(markets), basket_id))
            if indexes is not None:
                _compare(c, basket_id, indexes)
            now = c.execute(f"{_BASKET} WHERE b.id = ?", (basket_id,)).fetchone()
            if now["bio"] != bio.strip():
                c.execute(_BIO, (basket_id, str(today), bio.strip(), note.strip()))

    def delete_basket(self, basket_id: int) -> None:
        """With everything in it. Its number is never given to another one."""
        with self._open(write=True) as c:
            for table in (
                "prices",
                "splits",
                "fetches",
                "assets",
                "rules",
                "scans",
                "analyses",
                "cases",
                "strategies",
                "alerts",
                "watched",
                "news",
                "events",
                "bios",
                "compared",
            ):
                c.execute(f"DELETE FROM {table} WHERE basket_id = ?", (basket_id,))
            c.execute("DELETE FROM baskets WHERE id = ?", (basket_id,))

    def bios(self, basket_id: int) -> list[dict[str, Any]]:
        """Every version, the first one first."""
        with self._open() as c:
            return [
                dict(r) for r in c.execute("SELECT * FROM bios WHERE basket_id = ? ORDER BY id", (basket_id,))
            ]

    def strategy(self, basket_id: int) -> dict[str, Any]:
        """How it decides: words, and how much each score counts. Until the user saves one, all count the same."""
        saved = self.strategies(basket_id)
        return saved[-1]["strategy"] if saved else dict(NO_STRATEGY)

    def strategies(self, basket_id: int) -> list[dict[str, Any]]:
        """Every version, the first one first."""
        with self._open() as c:
            rows = c.execute("SELECT * FROM strategies WHERE basket_id = ? ORDER BY id", (basket_id,))
            return [{**dict(r), "strategy": json.loads(r["strategy"])} for r in rows]

    def save_strategy(self, basket_id: int, strategy: Mapping[str, Any], note: str, today: date) -> None:
        """Added to the earlier ones, with why it changed."""
        if strategy == self.strategy(basket_id):
            return
        with self._open(write=True) as c:
            c.execute(
                "INSERT INTO strategies (basket_id, day, strategy, note) VALUES (?, ?, ?, ?)",
                (basket_id, str(today), json.dumps(strategy), note.strip()),
            )

    # --- cases

    def cases(self, basket_id: int) -> dict[str, Case]:
        """The last one of each stock, by its symbol in the basket. A split since then is in its prices."""
        with self._open() as c:
            rows = c.execute(
                "SELECT symbol, content FROM cases WHERE id IN (SELECT max(id) FROM cases WHERE basket_id = ? GROUP BY symbol)",
                (basket_id,),
            ).fetchall()
            splits = [e for e in _events(c, basket_id) if e.kind == "split"]
        out = {r["symbol"]: from_json(json.loads(r["content"])) for r in rows}
        for e in splits:
            if (x := out.get(e.symbol)) and e.day > x.day:
                out[e.symbol] = after_splits(x, e.quantity)
        return out

    def save_cases(self, basket_id: int, cases: Mapping[str, Case]) -> None:
        with self._open(write=True) as c:
            c.executemany(
                "INSERT INTO cases (basket_id, symbol, content) VALUES (?, ?, ?)",
                [(basket_id, s, json.dumps(to_json(x))) for s, x in cases.items()],
            )

    # --- events

    def events(self, basket_id: int) -> list[Event]:
        """All events, with the splits that the scripts told of. The id of such a split is below 0."""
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
        add_capital: bool = False,
        new: Asset | None = None,
    ) -> int:
        """Raises Short when the cash is not enough, unless `add_capital`: then the missing capital is added with it.
        `new` is put into the basket with the buy, if it is not there yet."""
        with self._open(write=True) as c:
            if new and not _has(c, basket_id, symbol):
                _put_asset(c, basket_id, new, today)
            i = _insert(c, basket_id, Event(0, day, "buy", amount, symbol, quantity, note))
            _asset(c, basket_id, symbol)
            missing = _pay(c, basket_id, i)
            check(_events(c, basket_id), today)
            if missing and not add_capital:
                raise Short(missing, day)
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
        if kind == "buy":
            raise ValueError(kind)
        with self._open(write=True) as c:
            if kind == "split" and any(
                e.kind == "split" and e.symbol == symbol and abs(e.day - day) <= SAME_SPLIT
                for e in _events(c, basket_id)
            ):
                raise Refused(f"A split of {symbol} around that day is already there")
            i = _insert(c, basket_id, Event(0, day, kind, amount, symbol, quantity, note))
            check(_events(c, basket_id), today)
            return i

    def edit(
        self,
        basket_id: int,
        event_id: int,
        day: date,
        quantity: float,
        amount: float,
        note: str,
        today: date,
        add_capital: bool = False,
    ) -> None:
        """Corrects a mistake. Capital that was added with a buy shrinks with it, and grows only with `add_capital`."""
        with self._open(write=True) as c:
            old = _one(c, basket_id, event_id)
            had = c.execute("SELECT sum(amount) FROM events WHERE for_buy = ?", (event_id,)).fetchone()[0]
            missing = 0.0
            c.execute(
                "UPDATE events SET day = ?, quantity = ?, amount = ?, note = ?, for_buy = NULL WHERE id = ?",
                (str(day), quantity, amount, note.strip(), event_id),
            )
            if old.kind == "buy":
                missing = _pay(c, basket_id, event_id)
            check(_events(c, basket_id), today)
            if missing > (had or 0) + CENT and not add_capital:
                raise Short(missing - (had or 0), day)

    def delete(self, basket_id: int, event_id: int, today: date) -> None:
        """Takes the event out, and the capital that was added with it."""
        with self._open(write=True) as c:
            _one(c, basket_id, event_id)
            c.execute("DELETE FROM events WHERE id = ?", (event_id,))
            check(_events(c, basket_id), today)

    # --- assets

    def assets(self, basket_id: int) -> dict[str, Asset]:
        with self._open() as c:
            rows = c.execute(
                "SELECT * FROM assets WHERE basket_id = ? ORDER BY rowid", (basket_id,)
            ).fetchall()
        out = {}
        for r in rows:
            x = {k: r[k] for k in r.keys() if k not in ("basket_id", "added")}
            out[r["symbol"]] = Asset(**x)
        return out

    def add_asset(self, basket_id: int, asset: Asset, today: date) -> None:
        with self._open(write=True) as c:
            if _has(c, basket_id, asset.symbol):
                raise Refused(f"{asset.symbol} is already in this basket")
            _put_asset(c, basket_id, asset, today)

    def change_asset(self, basket_id: int, asset: Asset) -> None:
        """A new script is asked for every day still missing. The prices already saved stay."""
        with self._open(write=True) as c:
            old = _asset(c, basket_id, asset.symbol)
            c.execute("DELETE FROM assets WHERE basket_id = ? AND symbol = ?", (basket_id, asset.symbol))
            _put_asset(c, basket_id, asset, date.fromisoformat(old["added"]))
            if old["script"] != asset.script:
                c.execute("DELETE FROM fetches WHERE basket_id = ? AND symbol = ?", (basket_id, asset.symbol))

    def delete_asset(self, basket_id: int, symbol: str) -> None:
        """Only one that was never bought: the changelog needs the others."""
        with self._open(write=True) as c:
            _asset(c, basket_id, symbol)
            if c.execute(
                "SELECT 1 FROM events WHERE basket_id = ? AND symbol = ?", (basket_id, symbol)
            ).fetchone():
                raise Refused(f"{symbol} is in the changelog, so it can't be removed. Record a sale instead")
            for table in ("assets", "prices", "splits", "fetches", "cases", "news"):
                c.execute(f"DELETE FROM {table} WHERE basket_id = ? AND symbol = ?", (basket_id, symbol))

    # --- prices

    def sources(self) -> list[Source]:
        """Every asset with a script, and what every basket in use is compared with."""
        with self._open() as c:
            rows = c.execute(
                """SELECT a.basket_id, a.symbol, a.script, b.currency,
                     min(a.added, coalesce((SELECT min(day) FROM events e WHERE e.basket_id = a.basket_id AND e.symbol = a.symbol), a.added)) AS day
                   FROM assets a JOIN baskets b ON b.id = a.basket_id WHERE a.script != ''
                   UNION ALL
                   SELECT 0, x.symbol, '', b.currency, min(e.day) FROM events e JOIN baskets b ON b.id = e.basket_id
                     JOIN compared x ON x.basket_id = b.id GROUP BY x.symbol, b.currency"""
            ).fetchall()
            out = []
            for r in rows:
                key, script = (r["basket_id"], r["symbol"]), r["script"]
                if not r["basket_id"]:
                    key = (0, index_key(r["symbol"], r["currency"]))
                    script = index_script(r["symbol"], r["currency"])
                asked = c.execute(
                    "SELECT asked_from FROM fetches WHERE basket_id = ? AND symbol = ?", key
                ).fetchone()
                last = c.execute(
                    "SELECT max(day) FROM prices WHERE basket_id = ? AND symbol = ? AND final = 1 AND by_hand = 0",
                    key,
                ).fetchone()[0]
                out.append(
                    Source(
                        *key,
                        script,
                        r["currency"],
                        date.fromisoformat(r["day"]) - MARGIN,
                        _day(asked["asked_from"]) if asked else None,
                        _day(last),
                    )
                )
            return out

    def save_prices(
        self,
        source: Source,
        since: date,
        prices: Mapping[date, float],
        splits: Mapping[date, float],
        today: date,
        again: bool = False,
        name: str = "",
    ) -> None:
        """Adds a script's answer. A saved price of a past day stays as it is, and so does one entered by hand.

        `again`: this answer takes the place of all that scripts gave before.
        """
        key = (source.basket_id, source.symbol)
        with self._open(write=True) as c:
            if source.basket_id:  # changed or removed while the script ran: its answer is no longer wanted
                now = c.execute(
                    "SELECT script FROM assets WHERE basket_id = ? AND symbol = ?", key
                ).fetchone()
                if not now or now["script"] != source.script:
                    return
                c.execute(
                    "UPDATE assets SET name = ? WHERE basket_id = ? AND symbol = ? AND name = ''",
                    (name, *key),
                )
            if again:
                c.execute("DELETE FROM prices WHERE basket_id = ? AND symbol = ? AND by_hand = 0", key)
                c.execute("DELETE FROM splits WHERE basket_id = ? AND symbol = ?", key)
            c.executemany(
                """INSERT INTO prices VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT DO UPDATE SET price = excluded.price, final = excluded.final
                   WHERE final = 0 AND by_hand = 0""",
                [(*key, str(d), x, d < today) for d, x in prices.items()],
            )
            c.executemany(
                "INSERT OR IGNORE INTO splits (basket_id, symbol, day, ratio) VALUES (?, ?, ?, ?)",
                [(*key, str(d), x) for d, x in splits.items()],
            )
            asked = since if again or not source.asked_from else min(since, source.asked_from)
            c.execute("INSERT OR REPLACE INTO fetches VALUES (?, ?, ?, ?, '')", (*key, str(asked), _now()))

    def save_failure(self, source: Source, error: str) -> None:
        """The time of the last good answer stays, so that the page can say how old the prices are."""
        with self._open(write=True) as c:
            c.execute(
                "INSERT INTO fetches VALUES (?, ?, NULL, NULL, ?) ON CONFLICT DO UPDATE SET error = excluded.error",
                (source.basket_id, source.symbol, error),
            )

    def upload(self, basket_id: int, symbol: str, prices: Mapping[date, float | None], today: date) -> None:
        """Prices entered by the user, which win over the script's. None takes the day's price out."""
        if any(d > today for d in prices):
            raise Refused("A price is for a day in the future")
        with self._open(write=True) as c:
            _asset(c, basket_id, symbol)
            c.executemany(
                "DELETE FROM prices WHERE basket_id = ? AND symbol = ? AND day = ?",
                [(basket_id, symbol, str(d)) for d in prices],
            )
            c.executemany(
                "INSERT INTO prices VALUES (?, ?, ?, ?, 1, 1)",
                [(basket_id, symbol, str(d), x) for d, x in prices.items() if x is not None],
            )
            if None in prices.values():  # the script is asked for that day again
                c.execute(
                    "UPDATE fetches SET asked_from = NULL WHERE basket_id = ? AND symbol = ?",
                    (basket_id, symbol),
                )

    def prices(self, basket_id: int) -> dict[str, dict[date, float]]:
        """All saved prices of a basket's assets; of the indexes, by `index_key`, for basket 0."""
        out: dict[str, dict[date, float]] = {}
        with self._open() as c:
            for r in c.execute("SELECT symbol, day, price FROM prices WHERE basket_id = ?", (basket_id,)):
                out.setdefault(r["symbol"], {})[date.fromisoformat(r["day"])] = r["price"]
        return out

    def fetches(self, basket_id: int) -> dict[str, dict[str, Any]]:
        """By asset: when its script last gave prices, and what went wrong since ("" if nothing)."""
        with self._open() as c:
            rows = c.execute("SELECT symbol, at, error FROM fetches WHERE basket_id = ?", (basket_id,))
            return {r["symbol"]: {"at": r["at"], "error": r["error"]} for r in rows}

    # --- alerts

    def alerts(self, basket_id: int) -> list[Alert]:
        """Every one, the first one first."""
        with self._open() as c:
            rows = c.execute("SELECT * FROM alerts WHERE basket_id = ? ORDER BY id", (basket_id,))
            return [Alert(**{**dict(r), "gone": _day(r["gone"])}) for r in rows]

    def save_alerts(
        self,
        basket_id: int,
        new: Sequence[Alert],
        back: Sequence[int],
        gone: Sequence[int],
        today: date,
        at: str,
    ) -> None:
        """What one look found, and when it was: all of it or nothing, so that a cause is never told twice or lost."""
        with self._open(write=True) as c:
            c.executemany(
                "INSERT INTO alerts (basket_id, symbol, cause, verdict, text, at) VALUES (?, ?, ?, ?, ?, ?)",
                [(basket_id, x.symbol, x.cause, x.verdict, x.text, at) for x in new],
            )
            c.executemany("UPDATE alerts SET gone = NULL WHERE id = ?", [(i,) for i in back])
            c.executemany("UPDATE alerts SET gone = ? WHERE id = ?", [(str(today), i) for i in gone])
            c.execute("INSERT OR REPLACE INTO watched VALUES (?, ?)", (basket_id, at))

    def alerts_sent(self, ids: Sequence[int], at: str) -> None:
        with self._open(write=True) as c:
            c.executemany("UPDATE alerts SET sent = ? WHERE id = ?", [(at, i) for i in ids])

    def watched(self) -> dict[int, datetime]:
        """When each basket was last looked at for alerts."""
        with self._open() as c:
            return {
                r["basket_id"]: datetime.fromisoformat(r["at"]) for r in c.execute("SELECT * FROM watched")
            }

    def news(self, basket_id: int) -> dict[str, dict[str, Any]]:
        """The last look at each stock's news. `heard`: the last day with an answer."""
        out: dict[str, dict[str, Any]] = {}
        with self._open() as c:
            for r in c.execute("SELECT * FROM news WHERE basket_id = ? ORDER BY day", (basket_id,)):
                day, before = date.fromisoformat(r["day"]), out.get(r["symbol"], {"heard": None})
                out[r["symbol"]] = {
                    "day": day,
                    "answer": json.loads(r["answer"]) if r["answer"] else None,
                    "error": r["error"],
                    "tries": r["tries"],
                    "heard": before["heard"] if r["error"] else day,
                }
        return out

    def save_news(
        self, basket_id: int, symbol: str, day: date, answer: Mapping[str, Any] | None, error: str
    ) -> None:
        with self._open(write=True) as c:
            c.execute(
                """INSERT INTO news VALUES (?, ?, ?, ?, ?, 1)
                   ON CONFLICT DO UPDATE SET answer = excluded.answer, error = excluded.error, tries = tries + 1""",
                (basket_id, symbol, str(day), json.dumps(answer) if answer else None, error),
            )

    # --- settings

    def settings(self) -> dict[str, Any]:
        """Those that the user saved: see `settings.Settings`."""
        with self._open() as c:
            return {r["name"]: json.loads(r["value"]) for r in c.execute("SELECT * FROM settings")}

    def save_settings(self, values: Mapping[str, Any]) -> None:
        with self._open(write=True) as c:
            c.executemany(
                "INSERT OR REPLACE INTO settings VALUES (?, ?)",
                [(name, json.dumps(x)) for name, x in values.items()],
            )

    # --- finding stocks

    def rules(self, basket_id: int) -> dict[str, Any] | None:
        """What a scan looks for: see `finder.Rules`."""
        with self._open() as c:
            r = c.execute("SELECT rules FROM rules WHERE basket_id = ?", (basket_id,)).fetchone()
            return json.loads(r["rules"]) if r else None

    def save_rules(self, basket_id: int, rules: dict[str, Any]) -> None:
        with self._open(write=True) as c:
            c.execute("INSERT OR REPLACE INTO rules VALUES (?, ?)", (basket_id, json.dumps(rules)))

    def last_scan(self, basket_id: int) -> dict[str, Any] | None:
        with self._open() as c:
            r = c.execute(
                "SELECT scan FROM scans WHERE basket_id = ? ORDER BY id DESC LIMIT 1", (basket_id,)
            ).fetchone()
            return json.loads(r["scan"]) if r else None

    def save_scan(self, basket_id: int, scan: dict[str, Any], scan_id: int | None = None) -> int:
        """All of them are kept, with every stock looked at: to see later whether the picks were better than the rest."""
        with self._open(write=True) as c:
            i = c.execute(
                "INSERT OR REPLACE INTO scans VALUES (?, ?, ?)", (scan_id, basket_id, json.dumps(scan))
            ).lastrowid
            assert i
            return i

    def last_analysis(self, basket_id: int) -> dict[str, Any] | None:
        with self._open() as c:
            r = c.execute(
                "SELECT analysis FROM analyses WHERE basket_id = ? ORDER BY id DESC LIMIT 1", (basket_id,)
            ).fetchone()
            return json.loads(r["analysis"]) if r else None

    def save_analysis(self, basket_id: int, analysis: dict[str, Any]) -> None:
        """Apart from the scans, whose companies the next analysis is scored against."""
        with self._open(write=True) as c:
            c.execute(
                "INSERT INTO analyses (basket_id, analysis) VALUES (?, ?)", (basket_id, json.dumps(analysis))
            )


_BASKET = """SELECT b.id, b.name, b.currency, b.markets, g.bio FROM baskets b
  JOIN bios g ON g.id = (SELECT max(id) FROM bios WHERE basket_id = b.id)"""
# what each currency was compared with before it could be chosen
_FIRST_INDEX = {"GBP": "^FTAS", "INR": "^CRSLDX", "USD": "^GSPC"}
_BIO = "INSERT INTO bios (basket_id, day, bio, note) VALUES (?, ?, ?, ?)"


def index_key(symbol: str, currency: str) -> str:
    """Under what the prices of an index are kept. Two baskets can have the same one in different currencies."""
    return f"{symbol} {currency}"


def _basket(c: sqlite3.Connection, r: sqlite3.Row) -> dict[str, Any]:
    compared = c.execute(
        "SELECT symbol, label AS name FROM compared WHERE basket_id = ? ORDER BY place", (r["id"],)
    )
    return {**dict(r), "markets": r["markets"].split(","), "indexes": [dict(x) for x in compared]}


def _compare(c: sqlite3.Connection, basket_id: int, indexes: Sequence[tuple[str, str]]) -> None:
    c.execute("DELETE FROM compared WHERE basket_id = ?", (basket_id,))
    c.executemany(
        "INSERT INTO compared VALUES (?, ?, ?, ?)",
        [(basket_id, place, *x) for place, x in enumerate(indexes)],
    )


def _create_tables(c: sqlite3.Connection) -> None:
    """Those that are missing, inside a transaction, which executescript would end."""
    for statement in SCHEMA.split(";\n"):
        if "CREATE" in statement:
            c.execute(statement)


def _to_version_1(c: sqlite3.Connection) -> None:
    """Country became currency, goal became bio, stocks became assets with a price script. The closes were adjusted for splits
    and prices no longer are, so they are fetched again."""
    c.execute("ALTER TABLE baskets RENAME COLUMN country TO currency")
    c.execute("UPDATE baskets SET currency = CASE currency WHEN 'in' THEN 'INR' WHEN 'us' THEN 'USD' END")
    c.execute("ALTER TABLE goals RENAME COLUMN goal TO bio")
    c.execute("ALTER TABLE goals RENAME TO bios")
    for table in ("closes", "splits", "fetched"):
        c.execute(f"DROP TABLE {table}")
    stocks = c.execute(
        """SELECT s.*, b.currency, (SELECT min(day) FROM events e WHERE e.basket_id = s.basket_id AND e.symbol = s.symbol) AS added
           FROM stocks s JOIN baskets b ON b.id = s.basket_id"""
    ).fetchall()
    c.execute("DROP TABLE stocks")
    _create_tables(c)
    for s in stocks:
        currency = currencies()[s["currency"]]
        asset = Asset(
            s["symbol"],
            s["name"],
            script=currency.script("yahoo", s["symbol"]),
        )
        _put_asset(c, s["basket_id"], asset, _day(s["added"]) or currency.today())
        _keep_plan(c, s)


def _to_version_2(c: sqlite3.Connection) -> None:
    """The first tables of version 1 still had the plan of each asset beside it. Later ones didn't, under the same number."""
    if "reason" not in {r["name"] for r in c.execute("PRAGMA table_info(assets)")}:
        return
    for a in c.execute("SELECT * FROM assets").fetchall():
        _keep_plan(c, a)
    for column in ("reason", "sell_condition", "sell_below", "sell_above", "review_date"):
        c.execute(f"ALTER TABLE assets DROP COLUMN {column}")


def _to_version_4(c: sqlite3.Connection) -> None:
    """The prices of an index were under its currency; now that it can be changed they are under its own symbol."""
    for code, symbol in _FIRST_INDEX.items():
        for table in ("prices", "splits", "fetches"):
            c.execute(f"UPDATE {table} SET symbol = ? WHERE basket_id = 0 AND symbol = ?", (symbol, code))


def _to_version_5(c: sqlite3.Connection) -> None:
    """The markets and the index became a choice of each basket. Those that are there keep what they had."""
    r = c.execute("SELECT name FROM sqlite_master WHERE name = 'settings'").fetchone()
    r = r and c.execute("SELECT value FROM settings WHERE name = 'index'").fetchone()
    chosen: dict[str, str] = json.loads(r["value"]) if r else {}
    there = {x["name"] for x in c.execute("PRAGMA table_info(baskets)")}
    for column in {"markets", "index_symbol", "index_label"} - there:
        c.execute(f"ALTER TABLE baskets ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")
    for code, first in _FIRST_INDEX.items():
        known = currencies()[code].indexes
        symbol = chosen.get(code, first)
        symbol = symbol if symbol in known else first
        c.execute(
            "UPDATE baskets SET markets = ?, index_symbol = ?, index_label = ? WHERE currency = ?",
            (code, symbol, known[symbol], code),
        )
        for table in ("prices", "splits", "fetches"):
            c.executemany(
                f"UPDATE {table} SET symbol = ? WHERE basket_id = 0 AND symbol = ?",
                [(index_key(x, code), x) for x in known],
            )
    if r:
        c.execute("DELETE FROM settings WHERE name = 'index'")


def _to_version_6(c: sqlite3.Connection) -> None:
    """One index for each basket became as many as the user wants."""
    _create_tables(c)
    c.execute("INSERT INTO compared SELECT id, 0, index_symbol, index_label FROM baskets")
    for column in ("index_symbol", "index_label"):
        c.execute(f"ALTER TABLE baskets DROP COLUMN {column}")


def _keep_plan(c: sqlite3.Connection, asset: sqlite3.Row) -> None:
    buy = c.execute(
        "SELECT id, note FROM events WHERE basket_id = ? AND symbol = ? AND kind = 'buy' ORDER BY day, id",
        (asset["basket_id"], asset["symbol"]),
    ).fetchone()
    if buy:
        c.execute("UPDATE events SET note = ? WHERE id = ?", (_with_plan(buy["note"], asset), buy["id"]))


def _with_plan(note: str, stock: sqlite3.Row) -> str:
    """Earlier versions kept a plan for each stock, which nothing acted on. What the user wrote moves to why they bought it."""
    said = [
        ("", stock["reason"]),
        ("Sell when: ", stock["sell_condition"]),
        ("Sell below ", stock["sell_below"]),
        ("Sell above ", stock["sell_above"]),
        ("Review on ", stock["review_date"]),
    ]
    parts = [f"{label}{x:g}" if isinstance(x, float) else f"{label}{x}" for label, x in said if x]
    return ". ".join(x for x in (note, *parts) if x)


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _named(name: str) -> str:
    if not name.strip():
        raise Refused("The basket needs a name")
    return name.strip()


def _day(x: str | None) -> date | None:
    return date.fromisoformat(x) if x else None


def _events(c: sqlite3.Connection, basket_id: int) -> list[Event]:
    rows = c.execute("SELECT * FROM events WHERE basket_id = ? ORDER BY id", (basket_id,)).fetchall()
    out = [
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
    ]
    by_hand = [e for e in out if e.kind == "split"]
    for s in c.execute("SELECT * FROM splits WHERE basket_id = ? ORDER BY day", (basket_id,)):
        day = date.fromisoformat(s["day"])
        if not any(e.symbol == s["symbol"] and abs(e.day - day) <= SAME_SPLIT for e in by_hand):
            out.append(Event(-s["id"], day, "split", 0, s["symbol"], s["ratio"]))
    return out


def _one(c: sqlite3.Connection, basket_id: int, event_id: int) -> Event:
    found = next((e for e in _events(c, basket_id) if e.id == event_id and e.id > 0), None)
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


def _pay(c: sqlite3.Connection, basket_id: int, buy_id: int) -> float:
    """Adds the capital that this buy lacks, in the place of what was added with it before. Returns how much."""
    c.execute("DELETE FROM events WHERE for_buy = ?", (buy_id,))
    buy = _one(c, basket_id, buy_id)
    if missing := missing_cash(_events(c, basket_id), buy):
        _insert(
            c,
            basket_id,
            replace(buy, kind="money_in", amount=missing, symbol="", quantity=0, note=""),
            buy_id,
        )
    return missing


def _has(c: sqlite3.Connection, basket_id: int, symbol: str) -> bool:
    key = (basket_id, symbol)
    return bool(c.execute("SELECT 1 FROM assets WHERE basket_id = ? AND symbol = ?", key).fetchone())


def _asset(c: sqlite3.Connection, basket_id: int, symbol: str) -> sqlite3.Row:
    found = c.execute(
        "SELECT * FROM assets WHERE basket_id = ? AND symbol = ?", (basket_id, symbol)
    ).fetchone()
    if not found:
        raise Refused(f"{symbol or 'The asset'} is not in this basket. Add it first")
    return found


def _put_asset(c: sqlite3.Connection, basket_id: int, a: Asset, added: date) -> None:
    if not a.symbol:
        raise Refused("The asset needs a symbol")
    c.execute(
        "INSERT INTO assets VALUES (?, ?, ?, ?, ?, ?)",
        (
            basket_id,
            a.symbol,
            a.name.strip(),
            a.kind.strip() or "Other",
            a.script.strip(),
            str(added),
        ),
    )
