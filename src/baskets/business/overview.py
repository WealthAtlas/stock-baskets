"""What the pages show of a basket: every figure they draw is worked out here. Growth is in percent."""

from collections.abc import Mapping, Sequence
from dataclasses import asdict
from datetime import date
from typing import Any

from baskets.business.growth import (
    START,
    Closes,
    Event,
    cash,
    change,
    history,
    holding,
    in_order,
    parts,
    positions,
    units_moved,
)

JUMP = 1.7  # a price this many times the one before, or the inverse: rather a missing split than a real move


def _pct(x: float | None) -> float | None:
    return None if x is None else x * 100


def capital(events: Sequence[Event], day: date) -> float:
    """What was put in until `day`, less what was taken out."""
    return sum({"money_in": e.amount, "money_out": -e.amount}.get(e.kind, 0) for e in events if e.day <= day)


def summary(
    events: Sequence[Event], closes: Closes, indexes: Mapping[str, Mapping[date, float]], today: date
) -> dict[str, Any]:
    """`indexes` are the closes of each one it is compared with. `as_of` is the day of the oldest price used, None when a
    price is missing."""
    if not events:
        return {
            "value": 0.0,
            "capital": 0.0,
            "cash": 0.0,
            "gain": 0.0,
            "unit_price": None,
            "units": 0.0,
            "growth": None,
            "index_growth": dict.fromkeys(indexes),
            "since": None,
            "as_of": None,
        }
    first = min(e.day for e in events)
    now = history(events, closes, [today])[0]
    days = [p.price_day for p in positions(events, closes, today)]
    known = [d for d in days if d]
    put_in = capital(events, today)
    return {
        "value": now.value,
        "capital": put_in,
        "gain": None if now.value is None else now.value - put_in,
        "cash": cash(events),
        "unit_price": now.unit_price,
        "units": now.units,
        "growth": None if now.unit_price is None else _pct(now.unit_price / START - 1),
        "index_growth": {s: _pct(change(x, first, today)) for s, x in indexes.items()},
        "since": first,
        "as_of": None if len(known) < len(days) else min(known, default=today),
    }


def assets(
    events: Sequence[Event], closes: Closes, today: date
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """What is held, the largest first, and the cash. A share is unknown while the basket's value is."""
    total = history(events, closes, [today])[0].value
    held = positions(events, closes, today)

    def share(x: float | None) -> float | None:
        return _pct(x / total) if total and x is not None else None

    rows = [
        {
            "symbol": p.symbol,
            "quantity": p.quantity,
            "cost": p.cost,
            "average_cost": p.cost / p.quantity,
            "value": p.value,
            "growth": _pct(p.growth),
            "share": share(p.value),
            "price_day": p.price_day,
        }
        for p in sorted(held, key=lambda p: -(p.value or 0))
    ]
    money = cash(events)
    return rows, {"value": money, "share": share(money)}


def chart(
    events: Sequence[Event], closes: Closes, indexes: Mapping[str, Mapping[date, float]], today: date
) -> list[dict[str, Any]]:
    """The unit price and each index, all 100 at the start, the value and the capital, on each day that an index has a close.
    Without one, on the days that the stocks have."""
    if not events:
        return []
    first = min(e.day for e in events)
    open_days = {d for x in indexes.values() for d in x} or {d for x in closes.values() for d in x}
    days = sorted({first, today, *(d for d in open_days if first <= d <= today)})
    out = []
    for p in history(events, closes, days):
        moved = {s: change(x, first, p.day) for s, x in indexes.items()}
        out.append(
            {
                "day": p.day,
                "basket": p.unit_price,
                "indexes": {s: None if m is None else START * (1 + m) for s, m in moved.items()},
                "value": p.value,
                "capital": capital(events, p.day),
            }
        )
    return out


def slices(parts: Sequence[tuple[str, float | None]], most: int = 8) -> list[dict[str, Any]] | None:
    """A pie: the largest first, and the smallest in one slice when there are more than `most`. Parts of one name are added up.
    None when a value is unknown, because then no share is known."""
    total: dict[str, float] = {}
    for name, value in parts:
        if value is None:
            return None
        total[name] = total.get(name, 0) + value
    rows = sorted(((n, v) for n, v in total.items() if v >= 0.01), key=lambda x: -x[1])
    if len(rows) > most:
        rest = rows[most - 1 :]
        rows = [*rows[: most - 1], (f"{len(rest)} others", sum(v for _, v in rest))]
    whole = sum(v for _, v in rows)
    return [{"name": n, "value": v, "share": v / whole * 100} for n, v in rows]


def stock_chart(events: Sequence[Event], closes: Closes, symbol: str, today: date) -> list[dict[str, Any]]:
    """A stock on each day with a price: the price in today's shares, and what was held of it at its cost and its value."""
    return [asdict(x) for x in holding(events, closes, symbol, today)]


def money_lines(events: Sequence[Event], closes: Closes, today: date) -> dict[int, dict[str, Any]]:
    """By event: the units to record in Wealth Atlas. Not `final` before the day's last price is known."""
    days = {e.id: e.day for e in events}
    return {i: {"units": u, "final": days[i] < today} for i, u in units_moved(events, closes).items()}


def contributions(events: Sequence[Event], closes: Closes, today: date) -> list[dict[str, Any]]:
    """What each asset did for the growth, sold ones too, the most helpful first. The points add up to the basket's growth."""
    held = {p.symbol for p in positions(events, closes, today)}
    rows = [
        {
            "symbol": p.symbol,
            "gain": p.gain,
            "points": None if p.points is None else p.points / START * 100,
            "held": p.symbol in held,
        }
        for p in parts(events, closes, today)
    ]
    return sorted(rows, key=lambda r: (r["gain"] is None, -(r["gain"] or 0)))


def jumps(events: Sequence[Event], closes: Closes) -> list[dict[str, Any]]:
    """Price moves while an asset was held that look like a split nobody recorded: they would make the growth wrong."""
    out: list[dict[str, Any]] = []
    held: dict[str, float] = {}
    since: dict[str, date] = {}
    until: dict[str, date] = {}
    for e in in_order(events):
        if e.kind == "buy":
            since.setdefault(e.symbol, e.day)
            held[e.symbol] = held.get(e.symbol, 0) + e.quantity
            until.pop(e.symbol, None)
        elif e.kind == "split" and e.symbol in held:
            held[e.symbol] *= e.quantity
        elif e.kind == "sell":
            held[e.symbol] -= e.quantity
            if held[e.symbol] < 1e-6:
                until[e.symbol] = e.day
    for symbol, start in since.items():
        days = sorted(d for d in closes.get(symbol, {}) if start <= d <= until.get(symbol, d))
        for a, b in zip(days, days[1:], strict=False):
            ratio = closes[symbol][b] / closes[symbol][a]
            split = any(e.kind == "split" and e.symbol == symbol and a < e.day <= b for e in events)
            if not split and not 1 / JUMP < ratio < JUMP:
                out.append({"symbol": symbol, "day": b, "change": _pct(ratio - 1)})
    return out
