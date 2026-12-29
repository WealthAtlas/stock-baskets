"""Every stock of a market by name, so that a symbol can be found while typing. From Yahoo's screener, kept in HOME/stocks/ and read
again when it is a week old. When Yahoo doesn't answer, the old list stays in use."""

import json
import logging
import threading
import time
from pathlib import Path
from typing import Any

from baskets.technical import logs, yahoo
from baskets.technical.config import Currency

log = logging.getLogger("baskets.stocks")
WEEK_S = 7 * 86400
AGAIN_S = 600  # after a failure


class Stocks:
    def __init__(self, home: Path) -> None:
        self.folder = home / "stocks"
        self._lists: dict[
            str, tuple[float, list[dict[str, str]]]
        ] = {}  # when read, and the largest company first
        self._failed: dict[str, float] = {}
        self._lock = threading.Lock()  # one reads, the others wait for it

    def all(self, c: Currency) -> list[dict[str, str]]:
        """Takes up to 15 seconds when there is no list yet. Raises what the library raises."""
        with self._lock:
            file = self.folder / f"{c.code}.json"
            if c.code not in self._lists and file.exists():
                self._lists[c.code] = (file.stat().st_mtime, json.loads(file.read_text()))
            at, rows = self._lists.get(c.code, (0.0, []))
            now = time.time()
            if now - at < WEEK_S or (rows and now - self._failed.get(c.code, 0) < AGAIN_S):
                return rows
            try:
                rows = [
                    {"symbol": x["symbol"].removesuffix(c.suffix), "name": x["name"]}
                    for x in logs.call(
                        "Yahoo",
                        f"every stock in {c.code}",
                        lambda: yahoo.everything(c),
                        lambda x: f"{len(x)} stocks",
                    )
                ]
                if not rows:
                    raise RuntimeError("Yahoo's list is empty")
            except Exception as e:
                if c.code not in self._lists:
                    raise
                log.warning("the list of stocks in %s stays the old one: %r", c.code, e)
                self._failed[c.code] = now
                return self._lists[c.code][1]
            self.folder.mkdir(parents=True, exist_ok=True)
            part = file.with_suffix(".part")
            part.write_text(json.dumps(rows, ensure_ascii=False))
            part.replace(file)
            self._lists[c.code] = (now, rows)
            return rows

    def search(self, c: Currency, typed: str, most: int = 12) -> list[dict[str, str]]:
        return match(self.all(c), typed.strip().upper().removesuffix(c.suffix), most)

    def name(self, c: Currency, symbol: str) -> str:
        """Of a stock whose list is there already, or ""."""
        _, rows = self._lists.get(c.code, (0.0, []))
        return next((x["name"] for x in rows if x["symbol"] == symbol), "")


def match(rows: list[dict[str, str]], typed: str, most: int) -> list[dict[str, Any]]:
    """The symbol itself first, then symbols and names that start so, then names with every word typed. Larger companies first."""
    want = typed.strip().lower()
    words = want.split()
    if not words:
        return []

    def rank(x: dict[str, str]) -> int | None:
        symbol, name = x["symbol"].lower(), x["name"].lower()
        if symbol == want:
            return 0
        if symbol.startswith(want) or name.startswith(want):
            return 1
        parts = name.replace("-", " ").replace("(", " ").split()
        if all(any(p.startswith(w) for p in parts) for w in words):
            return 2
        return 3 if want in name or want in symbol else None

    found = [(r, i) for i, x in enumerate(rows) if (r := rank(x)) is not None]
    return [rows[i] for _, i in sorted(found)[:most]]
