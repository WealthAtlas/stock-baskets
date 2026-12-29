"""What may be recorded in a basket. Events that could not have happened are refused, with the reason."""

from collections.abc import Sequence
from datetime import date

from baskets.business.growth import TINY, Book, Event, in_order

CENT = 0.005  # cash this little below 0 is rounding


class Refused(Exception):
    """The change is not saved. The text is for the user."""


class Short(Refused):
    """A buy costs more than the capital that is free. Nothing is saved until the user agrees to add what is missing."""

    def __init__(self, missing: float, day: date) -> None:
        super().__init__(f"The buy costs {missing:,.2f} more than the cash that was free on {day:%-d %b %Y}")
        self.missing = missing


def check(events: Sequence[Event], today: date) -> None:
    """Goes through all events in order, so it also finds a later event that a correction made impossible."""
    book, seen = Book(), set()
    for e in in_order(events):
        on = f"{e.day:%-d %b %Y}"
        if e.day > today:
            raise Refused(f"{on} is in the future")
        if e.amount <= 0 and e.kind != "split":
            raise Refused("The amount must be more than 0")
        if e.quantity <= 0 and e.kind in ("buy", "sell", "split"):
            raise Refused("The quantity must be more than 0")
        held = book.held.get(e.symbol, 0)
        if e.kind == "sell" and e.quantity > held + TINY:  # no mutate: a rounding allowance
            raise Refused(f"{on}: {e.quantity:g} {e.symbol} sold, but only {held:g} held that day")
        if e.kind == "dividend" and e.symbol not in seen:
            raise Refused(f"{on}: a dividend from {e.symbol}, which was not bought by then")
        if e.kind == "buy":
            seen.add(e.symbol)
        before = book.cash
        book.add(e)
        if book.cash < -CENT:  # no mutate: a rounding allowance
            what = "taken out" if e.kind == "money_out" else "spent"
            raise Refused(f"{on}: {e.amount:,.2f} {what}, but only {before:,.2f} cash in the basket")


def missing_cash(events: Sequence[Event], buy: Event) -> float:
    """What must come in on the day of `buy` (one of `events`) to pay for it. Cash that a later event spends is not free."""
    book, lowest, bought = Book(), 0.0, False
    for e in in_order(events):
        book.add(e)
        bought = bought or e == buy
        if bought:
            lowest = min(lowest, book.cash)
    return -lowest if lowest < -CENT else 0.0  # no mutate: a rounding allowance
