"""What the pages show of a basket: every figure they draw is worked out here. Growth is in percent."""

from collections.abc import Mapping, Sequence
from datetime import date
from typing import Any

from baskets.business.growth import START, Closes, Event, cash, change, history, positions, units_moved


def _pct(x: float | None) -> float | None:
    return None if x is None else x * 100


def summary(
    events: Sequence[Event], closes: Closes, index: Mapping[date, float], today: date
) -> dict[str, Any]:
    """`as_of` is the day of the oldest price used, None when a price is missing."""
    if not events:
        return {
            "value": 0.0,
            "unit_price": None,
            "units": 0.0,
            "growth": None,
            "index_growth": None,
            "since": None,
            "as_of": None,
        }
    first = min(e.day for e in events)
    now = history(events, closes, [today])[0]
    days = [p.price_day for p in positions(events, closes, today)]
    known = [d for d in days if d]
    return {
        "value": now.value,
        "unit_price": now.unit_price,
        "units": now.units,
        "growth": None if now.unit_price is None else _pct(now.unit_price / START - 1),
        "index_growth": _pct(change(index, first, today)),
        "since": first,
        "as_of": None if len(known) < len(days) else min(known, default=today),
    }


def stocks(
    events: Sequence[Event], closes: Closes, today: date
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """The stocks held, the largest first, and the cash. A share is unknown while the basket's value is."""
    total = history(events, closes, [today])[0].value
    held = positions(events, closes, today)

    def share(x: float | None) -> float | None:
        return _pct(x / total) if total and x is not None else None

    rows = [
        {
            "symbol": p.symbol,
            "quantity": p.quantity,
            "cost": p.cost,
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
    events: Sequence[Event], closes: Closes, index: Mapping[date, float], today: date
) -> list[dict[str, Any]]:
    """The unit price and the index, both 100 at the start, on each day the market was open."""
    if not events:
        return []
    first = min(e.day for e in events)
    days = sorted({first, today, *(d for d in index if first <= d <= today)})
    out = []
    for p in history(events, closes, days):
        moved = change(index, first, p.day)
        out.append(
            {"day": p.day, "basket": p.unit_price, "index": None if moved is None else START * (1 + moved)}
        )
    return out


def money_lines(events: Sequence[Event], closes: Closes, today: date) -> dict[int, dict[str, Any]]:
    """By event: the units to record in Wealth Atlas. Not `final` before the day's last price is known."""
    days = {e.id: e.day for e in events}
    return {i: {"units": u, "final": days[i] < today} for i, u in units_moved(events, closes).items()}
