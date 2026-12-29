"""Keeps the saved closes up to date. When Yahoo fails, the ones already saved stay, and the pages show their age."""

import logging
import threading

from baskets.technical import yahoo
from baskets.technical.config import countries
from baskets.technical.store import Store

log = logging.getLogger("baskets.prices")
_one_at_a_time = threading.Lock()


def refresh(store: Store, symbol: str | None = None) -> None:
    """Every stock ever bought and the indexes, from the first day needed; or only `symbol` and the indexes.

    Always the whole period: a split changes every close before it.
    """
    with _one_at_a_time:
        stocks = store.wanted()
        needed = {s: day for s, day in stocks.items() if symbol in (None, s)}
        for code, day in store.first_days().items():
            needed[countries()[code].index] = day
        for s, answer in yahoo.prices(needed).items():
            if isinstance(answer, Exception):
                log.warning("no prices for %s: %r", s, answer)
            else:
                store.save_prices(s, needed[s], answer.closes, answer.splits)
