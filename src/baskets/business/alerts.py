"""Which of the things to do are new, so that the user is told of each once and not at every look."""

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import date


@dataclass(frozen=True)
class Alert:
    symbol: str
    cause: str  # see `plan.Line.causes`
    verdict: str  # what to do, see `plan.ORDER`
    text: str  # why
    id: int = 0
    basket_id: int = 0
    at: str = ""
    gone: date | None = None  # the day on which the cause was over
    sent: str | None = None  # to the phone


def compare(
    saved: Sequence[Alert], now: Mapping[tuple[str, str], Alert], unsure: Collection[str], today: date
) -> tuple[list[Alert], list[int], list[int]]:
    """The new ones, and the ids of those that are back and of those that are over. `now` is by symbol and cause.

    A price that goes to and fro over a line is one alert a day: what comes back on the day it went is the same one.
    `unsure`: stocks without a price to act on. What was said of them stays, or it would be said again when the price is back.
    """
    last = {(a.symbol, a.cause): a for a in saved}  # the later ones are last
    new = [x for key, x in now.items() if key not in last or ((gone := last[key].gone) and gone < today)]
    back = [last[key].id for key in now if key in last and last[key].gone == today]
    over = [a.id for key, a in last.items() if a.gone is None and key not in now and a.symbol not in unsure]
    return new, back, over
