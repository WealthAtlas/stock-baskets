"""Alerts: looks at each basket while its markets are open, saves what is new to do, and sends it to the phone with ntfy (https://ntfy.sh).

An alert is saved first and then sent, and tried again at the next look when ntfy failed. A topic of ntfy.sh is public to anyone who knows its
name, so the name is a random one, and a message never has an amount or a quantity in it.
"""

import logging
import secrets
from collections.abc import Collection, Sequence
from datetime import UTC, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from baskets.business import plan
from baskets.business.alerts import Alert, compare
from baskets.technical import finder, logs, news, today
from baskets.technical.config import Currency, currencies, markets
from baskets.technical.store import Store

log = logging.getLogger("baskets.watch")
NTFY = "https://ntfy.sh/"
SETTLED = timedelta(minutes=30)  # after the close: free prices come late
FAILING = timedelta(days=1)  # a price script that gave nothing for so long is told
MOST = 3500  # bytes of a message: ntfy takes 4096 and makes a file of a longer one
TRADES = (
    "sell",
    "trim",
    "more",
    "buy",
)  # the causes that ask for one; any other asks for a look, on a stock to trim too
SAY = {"sell": "Sell", "trim": "Trim", "look": "Look closer", "more": "Buy more", "buy": "Buy"}


def due(where: Sequence[Currency], last: datetime | None, now: datetime) -> bool:
    """While one of the markets is open, and once after each close: later too, when the Mac slept then."""
    if last is None:
        return True
    for m in where:
        zone = ZoneInfo(m.timezone)
        opens, closes = (time.fromisoformat(x) for x in m.hours)
        for back in range(8):
            day = now.astimezone(zone).date() - timedelta(days=back)
            start = datetime.combine(day, opens, zone)
            end = datetime.combine(day, closes, zone) + SETTLED
            if day.weekday() >= 5 or start > now:
                continue
            if now <= end or last < end:
                return True
            break
    return False


def check(store: Store, now: datetime | None = None, changed: Collection[int] = ()) -> None:
    """Every basket that is due or `changed`, and then what the phone has not got yet. One that fails doesn't stop the others."""
    now = now or datetime.now(UTC)
    watched = store.watched()
    for b in store.baskets():
        try:
            if b["id"] in changed or due(
                [markets()[code] for code in b["markets"]], watched.get(b["id"]), now
            ):
                look(store, b, now)
        except Exception:
            log.exception("%s was not looked at for alerts", b["name"])
    send_new(store)


def look(store: Store, basket: dict[str, Any], now: datetime) -> None:
    i, day = basket["id"], currencies()[basket["currency"]].today()
    made, _ = today.decide(store, basket, finder.rules_of(store, i).model_dump())
    found = {
        (x.symbol, cause): Alert(x.symbol, cause, x.verdict if cause in TRADES else "look", text)
        for x in made.lines
        if x.verdict in plan.TO_DO
        for cause, text in x.causes
    }
    fetches, read = store.fetches(i), store.news(i)
    for x in made.lines:
        got = fetches.get(x.symbol)
        if x.held and got and got["error"] and _failing(got["at"], now):
            text = "Its prices could not be read for a day, so its alerts may be late"
            found[x.symbol, "no_prices"] = Alert(x.symbol, "no_prices", "look", text)
        last = read.get(x.symbol)
        if x.held and last and last["error"] and last["tries"] >= news.TRIES:
            text = f"Claude could not read its news on {last['day']}. Look yourself, and see the Logs page"
            found[x.symbol, "no_news"] = Alert(x.symbol, "no_news", "look", text)
    # without the value of the basket there are no trims and buys at all, which doesn't mean that they are over
    worth = any(x.share_now is not None for x in made.lines)
    unsure = {x.symbol for x in made.lines if not worth or not x.price_known}
    new, back, over = compare(store.alerts(i), found, unsure, day)
    store.save_alerts(i, new, back, over, day, now.astimezone(UTC).isoformat(timespec="seconds"))
    if new:
        said = ", ".join(f"{x.symbol} {x.cause}" for x in new)
        log.info("%s: %d new: %s", basket["name"], len(new), said)


def _failing(at: str | None, now: datetime) -> bool:
    return at is None or now - datetime.fromisoformat(at) > FAILING


def late(store: Store, now: datetime | None = None) -> bool:
    """Whether a look that was due an hour ago has not come."""
    then, watched = (now or datetime.now(UTC)) - timedelta(hours=1), store.watched()
    return any(
        (last := watched.get(b["id"])) is not None
        and last < then
        and due([markets()[code] for code in b["markets"]], last, then)
        for b in store.baskets()
    )


# --- the phone


def topic(store: Store) -> str:
    """Where the messages go; "" when they are off. It counts only where it was turned on: a copy of the database sends nothing."""
    saved = store.settings().get("phone") or {}
    return str(saved["topic"]) if saved.get("home") == str(store.home.resolve()) else ""


def turn(store: Store, on: bool) -> None:
    """A new name each time it is turned on: who knew the old one hears nothing more."""
    phone = {"topic": f"baskets-{secrets.token_urlsafe(18)}", "home": str(store.home.resolve())}
    store.save_settings({"phone": phone if on else None})


def send(topic: str, title: str, message: str) -> None:
    def ask() -> httpx.Response:
        # the topic is in the body and not in the address, which would land in the logs
        r = httpx.post(NTFY, json={"topic": topic, "title": title, "message": message}, timeout=20)
        return r.raise_for_status()

    logs.call("Alerts", f"To the phone, {title}", ask, lambda r: r.status_code, request=message)


def send_new(store: Store) -> None:
    """One message for each basket, with all that is still to do and not sent."""
    to = topic(store)
    for b in store.baskets() if to else ():
        waiting = [a for a in store.alerts(b["id"]) if a.sent is None and a.gone is None]
        if not waiting:
            continue
        names = {s: a.name for s, a in store.assets(b["id"]).items()}
        try:
            send(to, b["name"], message(waiting, names))
        except httpx.HTTPError:
            continue  # it is in the log, and tried again at the next look
        store.alerts_sent([a.id for a in waiting], datetime.now(UTC).isoformat(timespec="seconds"))


def message(alerts: Sequence[Alert], names: dict[str, str]) -> str:
    """The most urgent first. What doesn't fit is counted."""
    lines: list[str] = []
    ordered = sorted(alerts, key=lambda a: plan.ORDER.index(a.verdict))
    for n, a in enumerate(ordered):
        why = a.text if len(a.text) <= 300 else a.text[:299] + "…"
        line = f"{SAY[a.verdict]}: {names.get(a.symbol) or a.symbol}. {why}"
        if len("\n\n".join([*lines, line]).encode()) > MOST:
            lines.append(f"And {len(ordered) - n} more in the app")
            break
        lines.append(line)
    return "\n\n".join(lines)
