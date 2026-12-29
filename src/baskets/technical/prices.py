"""Fills in the prices that are missing. One that is saved for a past day never changes; when a script fails, all saved ones stay."""

import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta

from baskets.technical import logs, scripts
from baskets.technical.config import currencies, markets, place
from baskets.technical.store import Source, Store

log = logging.getLogger("baskets.prices")
_one_at_a_time = threading.Lock()
OVERLAP = timedelta(days=7)  # asked again each time: a price or a split that the source published late


def ask_from(s: Source) -> date:
    """All of it the first time, or when an earlier day is needed than ever asked for. After that only what is new."""
    if s.asked_from is None or s.last is None or s.asked_from > s.needed:
        return s.needed
    return max(s.needed, s.last - OVERLAP)


def refresh(
    store: Store, basket_id: int | None = None, symbol: str | None = None, again: bool = False
) -> None:
    """Every asset and index; or the assets of one basket, or one asset, with the indexes.

    `again` puts the script's answer in the place of all that it gave before, for a script that was wrong.
    """

    def one(s: Source) -> None:
        since = s.needed if again and s.basket_id else ask_from(s)
        if s.basket_id:
            until = today = place(currencies()[s.currency], s.symbol)[0].today()
        else:  # it can be of any market: a day is over when it is over in all
            days = [m.today() for m in markets().values()]
            until, today = max(days), min(days)
        try:
            answer = logs.call(
                "Prices",
                f"{s.symbol} from {since}",
                lambda: scripts.run(s.script, since, until, s.currency),
                lambda a: f"{len(a.prices)} days, the last {max(a.prices)}",
            )
        except Exception as e:
            if not isinstance(e, scripts.ScriptError):
                log.exception("the script of %s", s.symbol)
            store.save_failure(s, str(e))
        else:
            store.save_prices(
                s, since, answer.prices, answer.splits, today, again and s.basket_id != 0, answer.name
            )

    with _one_at_a_time:
        wanted = [
            s
            for s in store.sources()
            if not s.basket_id or (basket_id in (None, s.basket_id) and symbol in (None, s.symbol))
        ]
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(one, wanted))
