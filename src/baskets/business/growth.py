"""Holdings, value and growth, worked out from a basket's events and the closes. Nothing here is stored.

A basket has units, like a fund. Money in buys units and money out sells them at the unit price of that day; trades and
dividends leave the number of units alone. So the unit price shows how the stocks did, whatever money came and went.

Prices are as traded on their day and never change afterwards, so the value on a day is the quantity held x the price of that day.
Only a price from before a split, used on or after the day of the split, is divided by its ratio.
"""

from bisect import bisect_right
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from typing import Literal

Kind = Literal["money_in", "money_out", "buy", "sell", "dividend", "split"]
Closes = Mapping[str, Mapping[date, float]]  # symbol -> day -> price as traded, adjusted for nothing

START = 100.0  # the first unit price
TINY = 1e-6  # less than this is a rounding rest: no shares, no money, no units
# on one day: a split is before trades, and money comes in before it is spent. Otherwise as recorded.
_FIRST: dict[str, int] = {"split": 0, "money_in": 1}


@dataclass(frozen=True)
class Event:
    id: int
    day: date
    kind: Kind
    amount: float = 0  # the total in the basket's currency, fees included
    symbol: str = ""
    quantity: float = 0  # of a split: its ratio, 2 for 2-for-1
    note: str = ""


@dataclass(frozen=True)
class Point:
    """A basket at the end of a day. None is unknown: a held stock without any close."""

    day: date
    value: float | None
    units: float | None
    unit_price: float | None


@dataclass(frozen=True)
class Position:
    symbol: str
    quantity: float
    cost: float  # the average cost of what is still held
    value: float | None
    growth: float | None  # 0.1 is +10%
    price_day: date | None  # the day of the close behind `value`


@dataclass(frozen=True)
class Part:
    """What one asset, held or sold, did for the basket. The gains add up to value less capital, the points to the growth."""

    symbol: str
    gain: float | None  # value now + sold for + dividends - paid
    points: float | None  # of the unit price: the basket grew by this many of its first 100


@dataclass(frozen=True)
class Held:
    """One asset at the end of a day."""

    day: date
    price: float  # in today's shares: divided by every split since, so that a split is not a fall
    cost: float | None
    value: float | None


def in_order(events: Sequence[Event]) -> list[Event]:
    return sorted(events, key=lambda e: (e.day, _FIRST.get(e.kind, 2), e.id))


@dataclass
class Book:
    """Cash and shares after some events."""

    cash: float = 0
    held: dict[str, float] = field(default_factory=dict)
    cost: dict[str, float] = field(default_factory=dict)

    def add(self, e: Event) -> None:
        if e.kind in ("money_in", "dividend"):
            self.cash += e.amount
        elif e.kind == "money_out":
            self.cash -= e.amount
        elif e.kind == "split":
            if e.symbol in self.held:
                self.held[e.symbol] *= e.quantity
        elif e.kind == "buy":
            self.cash -= e.amount
            self.held[e.symbol] = self.held.get(e.symbol, 0) + e.quantity
            self.cost[e.symbol] = self.cost.get(e.symbol, 0) + e.amount
        else:
            self.cash += e.amount
            had = self.held.get(e.symbol, 0)
            left = had - e.quantity
            if left < TINY:  # no mutate: a rounding allowance
                self.held.pop(e.symbol, None)
                self.cost.pop(e.symbol, None)
            else:
                self.held[e.symbol] = left
                self.cost[e.symbol] *= left / had


class _Prices:
    """Looks up prices for one basket."""

    def __init__(self, events: Sequence[Event], closes: Closes) -> None:
        self.closes = closes
        self.days = {s: sorted(c) for s, c in closes.items()}
        self.splits = [e for e in events if e.kind == "split"]

    def last(self, symbol: str, day: date) -> date | None:
        """The day of the last close, on `day` or before it."""
        days = self.days.get(symbol, [])
        i = bisect_right(days, day)
        return days[i - 1] if i else None

    def worth(self, symbol: str, quantity: float, day: date) -> float | None:
        at = self.last(symbol, day)
        if at is None:
            return None
        for s in self.splits:
            if s.symbol == symbol and at < s.day <= day:  # the price is from before the split
                quantity /= s.quantity
        return quantity * self.closes[symbol][at]

    def value(self, book: Book, day: date) -> float | None:
        total = book.cash
        for symbol, quantity in book.held.items():
            worth = self.worth(symbol, quantity, day)
            if worth is None:
                return None
            total += worth
        return total


class _Fund:
    """The basket as units. `units` is None once money moved on a day when the value was unknown."""

    def __init__(self, prices: _Prices) -> None:
        self.prices, self.book = prices, Book()
        self.units: float | None = 0
        self.last_price = START  # the last known unit price: what new money pays when there are no units
        # by asset: its worth when last looked at, plus what was bought since, less what came out. None is unknown
        self.base: dict[str, float | None] = {}
        self.points: dict[str, float | None] = {}

    def unit_price(self, day: date) -> tuple[float | None, float | None]:
        """The value and the unit price at the close of `day`."""
        value = self.prices.value(self.book, day)
        if value is None or self.units is None:
            return value, None
        if self.units:
            self.last_price = value / self.units
        return value, self.last_price

    def share_out(self, day: date) -> None:
        """Gives each asset its part of the move in the unit price since the last time. Exact while the units stay the same,
        so it is done before they change."""
        for symbol, base in self.base.items():
            quantity = self.book.held.get(symbol)
            worth = self.prices.worth(symbol, quantity, day) if quantity else 0
            points = self.points[symbol]
            if points is None or worth is None or base is None or self.units is None:
                self.points[symbol] = None
            elif self.units:
                self.points[symbol] = points + (worth - base) / self.units
            self.base[symbol] = worth

    def _flow(self, symbol: str, amount: float) -> None:
        """Money into an asset, or out of it (below 0)."""
        base = self.base.setdefault(symbol, 0)
        self.points.setdefault(symbol, 0)
        self.base[symbol] = None if base is None else base + amount

    def add(self, e: Event) -> float | None:
        """Takes the event in. Returns the units it bought, or sold (below 0); None if unknown."""
        moved: float | None = 0
        if e.kind in ("money_in", "money_out"):
            self.share_out(e.day)
            _, price = self.unit_price(e.day)
            if price is None:
                moved = None
            else:
                moved = (e.amount if e.kind == "money_in" else -e.amount) / price
        elif e.kind == "dividend" and self.units == 0:
            # paid out after everything was withdrawn: it is money coming in, or it would belong to nobody
            moved = e.amount / self.last_price
        elif e.kind != "split":
            self._flow(e.symbol, e.amount if e.kind == "buy" else -e.amount)
        self.book.add(e)
        if self.units is None or moved is None:
            self.units = None
        else:
            self.units += moved
            if self.units < TINY:  # no mutate: a rounding allowance
                self.units = 0
        if not self.book.held and abs(self.book.cash) < TINY:  # no mutate: a rounding allowance
            self.units = 0  # nothing is left, so this is known again
        return moved


def cash(events: Sequence[Event]) -> float:
    book = Book()
    for e in in_order(events):
        book.add(e)
    return book.cash


def history(events: Sequence[Event], closes: Closes, days: Sequence[date]) -> list[Point]:
    """The basket at the close of each of `days`, which are in order."""
    fund, left, out = _Fund(_Prices(events, closes)), in_order(events), []
    for day in days:
        while left and left[0].day <= day:
            fund.add(left.pop(0))
        value, price = fund.unit_price(day)
        out.append(Point(day, value, fund.units, price))
    return out


def units_moved(events: Sequence[Event], closes: Closes) -> dict[int, float | None]:
    """The units each money in bought and each money out sold (below 0), by event id: what to type into Wealth Atlas."""
    fund = _Fund(_Prices(events, closes))
    moved = {e.id: (e.kind, fund.add(e)) for e in in_order(events)}
    return {i: units for i, (kind, units) in moved.items() if kind in ("money_in", "money_out")}


def positions(events: Sequence[Event], closes: Closes, today: date) -> list[Position]:
    book, prices = Book(), _Prices(events, closes)
    for e in in_order(events):
        if e.day <= today:
            book.add(e)
    out = []
    for symbol, quantity in book.held.items():
        cost, value = book.cost[symbol], prices.worth(symbol, quantity, today)
        growth = None if value is None else value / cost - 1
        out.append(Position(symbol, quantity, cost, value, growth, prices.last(symbol, today)))
    return out


def holding(events: Sequence[Event], closes: Closes, symbol: str, today: date) -> list[Held]:
    """One asset on each day it has a price, and today. Cost and value are None while nothing is held."""
    book, prices, left, out = Book(), _Prices(events, closes), in_order(events), []
    known = {d for d in closes.get(symbol, {}) if d <= today}
    for day in sorted(known | {today}) if known else []:
        while left and left[0].day <= day:
            book.add(left.pop(0))
        at = prices.last(symbol, day)
        assert at
        price = closes[symbol][at]
        for s in prices.splits:
            if s.symbol == symbol and at < s.day <= today:
                price /= s.quantity
        quantity = book.held.get(symbol)
        value = prices.worth(symbol, quantity, day) if quantity else None
        out.append(Held(day, price, book.cost.get(symbol), value))
    return out


def parts(events: Sequence[Event], closes: Closes, today: date) -> list[Part]:
    """Every asset ever bought, in the order of the first buy."""
    fund = _Fund(_Prices(events, closes))
    flows: dict[str, float] = {}
    for e in in_order(events):
        fund.add(e)
        if e.kind == "buy":
            flows[e.symbol] = flows.get(e.symbol, 0) - e.amount
        elif e.kind in ("sell", "dividend"):
            flows[e.symbol] += e.amount
    fund.share_out(today)
    out = []
    for symbol, flow in flows.items():
        worth = fund.base[symbol]
        out.append(Part(symbol, None if worth is None else worth + flow, fund.points[symbol]))
    return out


def change(closes: Mapping[date, float], since: date, until: date) -> float | None:
    """How much an index moved, 0.1 for +10%, from its close on `since` (or the last before it). None if unknown."""
    days = sorted(closes)
    a, b = bisect_right(days, since), bisect_right(days, until)
    return closes[days[b - 1]] / closes[days[a - 1]] - 1 if a else None
