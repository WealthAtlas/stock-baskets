"""Gives a copy of the real data to the version of the pages that works without this server (docs/no-backend.md): `uv run python ops/export.py`.

It writes a backup of web/src/local/backup.ts, and gives it to the wealth-runner as the last one. Then: Settings, "Restore the last one", at the
new address. The real database is only copied. It goes when the Python code goes.
"""

import argparse
import json
import shutil
import sqlite3
import tempfile
from pathlib import Path
from typing import Any

import httpx

from baskets.technical.config import HOME

RUNNER = "http://127.0.0.1:8771"
Row = dict[str, Any]


def tables(home: Path) -> dict[str, list[Row]]:
    """The rows as web/src/local/db.ts has them."""
    with tempfile.TemporaryDirectory() as d:
        for f in home.glob("baskets.db*"):
            shutil.copy(f, d)
        db = sqlite3.connect(Path(d) / "baskets.db")
        db.row_factory = sqlite3.Row

        def rows(table: str, order: str = "rowid") -> list[Row]:
            return [dict(r) for r in db.execute(f"SELECT * FROM {table} ORDER BY {order}")]

        def read(table: str, column: str) -> list[Row]:
            """With a column that is JSON."""
            return [{**r, column: json.loads(r[column]) if r[column] else None} for r in rows(table)]

        compared = rows("compared", "basket_id, place")
        prices: dict[tuple[int, str], dict[str, Row]] = {}
        for r in rows("prices", "basket_id, symbol, day"):
            day = {"price": r["price"], "final": bool(r["final"]), "by_hand": bool(r["by_hand"])}
            prices.setdefault((r["basket_id"], r["symbol"]), {})[r["day"]] = day
        out = {
            "baskets": [
                {
                    **b,
                    "markets": b["markets"].split(","),
                    "indexes": [
                        {"symbol": x["symbol"], "name": x["label"]}
                        for x in compared
                        if x["basket_id"] == b["id"]
                    ],
                }
                for b in rows("baskets")
            ],
            "assets": [{"id": i, **a} for i, a in enumerate(rows("assets"), 1)],
            "prices": [{"basket_id": b, "symbol": s, "days": days} for (b, s), days in prices.items()],
            "strategies": read("strategies", "strategy"),
            "cases": read("cases", "content"),
            "rules": read("rules", "rules"),
            "scans": read("scans", "scan"),
            "analyses": read("analyses", "analysis"),
            "news": read("news", "answer"),
            "settings": read("settings", "value"),
        }
        for same in ("bios", "events", "splits", "fetches", "alerts", "watched"):
            out[same] = rows(same)
        db.close()
        return out


def backup(home: Path) -> dict[str, Any]:
    return {"app": "stock-baskets", "version": 1, "tables": tables(home)}


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--home", type=Path, default=HOME, help="where the real data is; only a copy is opened")
    a.add_argument("--runner", default=RUNNER)
    o = a.parse_args()
    made = backup(o.home)
    r = httpx.post(f"{o.runner}/backup", json=made, headers={"Origin": "http://127.0.0.1:8770"}, timeout=60)
    r.raise_for_status()
    print(f"{len(made['tables']['baskets'])} baskets, given to the runner at {r.json()['at']}")


if __name__ == "__main__":
    main()
