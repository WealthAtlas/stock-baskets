"""The logs behind the Logs page: one file per day, HOME/logs/<YYYY-MM-DD>.jsonl, kept for KEEP_DAYS.

Everything written with Python's `logging` lands there once `start` has run. `call` and `note` add what a plain message has no
place for: who was called, how long it took, the request and the response. A fault in logging never stops the work: neither raises,
and another thread writes the file.
"""

import json
import logging
import threading
import time
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from logging.handlers import QueueHandler, QueueListener
from pathlib import Path
from queue import SimpleQueue
from typing import Any

KEEP_DAYS = 14
MAX_BODY = 20_000  # characters kept of a request or a response
SOURCES = ("UI", "Claude", "Scans", "Prices", "Yahoo", "Alerts", "Backend")
# which source a plain message belongs to, by the start of its logger's name
_LOGGERS = {
    "baskets.claude": "Claude",
    "baskets.finder": "Scans",
    "baskets.prices": "Prices",
    "baskets.stocks": "Yahoo",
    "baskets.yahoo": "Yahoo",
    "baskets.watch": "Alerts",
    "baskets.news": "Alerts",
    "yfinance": "Yahoo",
}
_log = logging.getLogger("baskets.calls")


# --- writing


def _body(x: Any) -> str | None:
    if x is None:
        return None
    s = x if isinstance(x, str) else json.dumps(x, default=str, ensure_ascii=False)
    return s if len(s) <= MAX_BODY else f"{s[:MAX_BODY]}… ({len(s)} characters)"


def note(
    source: str,
    text: str,
    level: int = logging.INFO,
    ms: float | None = None,
    request: Any = None,
    response: Any = None,
    at: str | None = None,
) -> None:
    """One row. The bodies are turned into text now: what they point to may change before the file is written."""
    try:
        row = {"source": source, "ms": None if ms is None else round(ms), "at": at}
        _log.log(level, "%s", text, extra={**row, "request": _body(request), "response": _body(response)})
    except Exception:
        _log.warning("a log row was lost", exc_info=True)


def call[T](source: str, what: str, ask: Callable[[], T], say: Callable[[T], Any], request: Any = None) -> T:
    """Runs `ask`, a call to an outside service, and logs it: `say` picks what is worth keeping of the answer."""
    start = time.monotonic()
    try:
        out = ask()
    except Exception as e:
        note(source, f"{what}: failed, {e}", logging.WARNING, (time.monotonic() - start) * 1000, request)
        raise
    ms = (time.monotonic() - start) * 1000
    try:
        said = say(out)
        short = _body(said) or ""
        text = f"{what}: {short if len(short) <= 120 else short[:120] + '…'}"
        note(source, text, ms=ms, request=request, response=said)
    except Exception as e:
        note(source, f"{what}: answered, not readable for the log ({e!r})", ms=ms, request=request)
    return out


def _source(r: logging.LogRecord) -> str:
    return next((s for name, s in _LOGGERS.items() if r.name.startswith(name)), "Backend")


class _DayFile(logging.Handler):
    """Runs in the listener's thread."""

    def __init__(self, folder: Path) -> None:
        super().__init__()
        self.folder = folder
        self.day: date | None = None

    def emit(self, r: logging.LogRecord) -> None:
        try:
            made = datetime.fromtimestamp(r.created).astimezone()
            row = {
                "at": getattr(r, "at", None) or made.astimezone(UTC).isoformat(),
                "level": r.levelname,
                "source": getattr(r, "source", None) or _source(r),
                "text": r.getMessage(),
                **{k: getattr(r, k, None) for k in ("ms", "request", "response")},
            }
            if made.date() != self.day:
                self.folder.mkdir(parents=True, exist_ok=True)
                _delete_old(self.folder, made.date())
                self.day = made.date()
            with (self.folder / f"{made.date()}.jsonl").open("ab", buffering=0) as f:
                f.write(json.dumps(row).encode() + b"\n")
        except Exception:
            self.handleError(r)


def _delete_old(folder: Path, today: date) -> None:
    for d in days(folder):
        if d < today - timedelta(days=KEEP_DAYS):
            (folder / f"{d}.jsonl").unlink(missing_ok=True)


def start(folder: Path) -> Callable[[], None]:
    """Sends everything logged from now on to the day's file. Returns what stops it, once all is written."""
    queue: SimpleQueue[logging.LogRecord] = SimpleQueue()
    to_queue, listener = QueueHandler(queue), QueueListener(queue, _DayFile(folder))
    logging.getLogger().addHandler(to_queue)
    listener.start()

    def stop() -> None:
        logging.getLogger().removeHandler(to_queue)
        listener.stop()

    return stop


# --- reading

_lock = threading.Lock()
# the day last looked at: how far its file was read, and its rows without the bodies
_file: Path | None = None
_end = 0
_rows: list[dict[str, Any]] = []


def days(folder: Path) -> list[date]:
    """The days with a log, newest first."""
    out = []
    for f in folder.glob("*.jsonl"):
        try:
            out.append(date.fromisoformat(f.stem))
        except ValueError:
            continue
    return sorted(out, reverse=True)


def _read(f: Path) -> list[dict[str, Any]]:
    """The day's rows. Only what was added since the last look is read: the page asks every few seconds."""
    global _file, _end, _rows
    with _lock:
        if f != _file:
            _file, _end, _rows = f, 0, []
        try:
            with f.open("rb") as lines:
                lines.seek(_end)
                for line in lines:
                    if not line.endswith(b"\n"):  # still being written
                        break
                    try:
                        x = json.loads(line)
                        more = bool(x.pop("request") or x.pop("response"))
                        x.pop("response", None)
                        _rows.append({**x, "id": _end, "more": more})
                    except (ValueError, KeyError):  # cut off by a crash
                        pass
                    _end += len(line)
        except FileNotFoundError:
            pass
        return list(_rows)


def rows(
    folder: Path, day: date, source: str = "", problems: bool = False, q: str = "", limit: int = 500
) -> dict[str, Any]:
    """The newest `limit` rows that fit, and how many fit in all."""
    q = q.lower()
    found = [
        x
        for x in _read(folder / f"{day}.jsonl")
        if (not source or x["source"] == source)
        and (not problems or x["level"] not in ("DEBUG", "INFO"))
        and q in x["text"].lower()
    ]
    found.sort(key=lambda x: x["at"], reverse=True)  # the pages' rows can come in late
    return {"total": len(found), "rows": found[:limit]}


def row(folder: Path, day: date, at: int) -> dict[str, Any] | None:
    """One whole row, with its request and response. `at` is its `id`: where it starts in the file."""
    try:
        with (folder / f"{day}.jsonl").open("rb") as f:
            f.seek(at)
            x = json.loads(f.readline())
    except (OSError, ValueError):
        return None
    return x if isinstance(x, dict) else None
