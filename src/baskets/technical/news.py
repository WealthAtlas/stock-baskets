"""The news of what is held: Claude looks once a day for each stock, in the hour before its market opens, or later when the Mac slept then.

What it finds can change the verdict in the stock's case, never the prices to act at. A failed look is tried again, TRIES times a day.
"""

import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from baskets.advisor import news, strategy
from baskets.advisor.model import Ask
from baskets.business import overview
from baskets.business.case import hear
from baskets.technical.config import Currency, currencies, place
from baskets.technical.store import Store

log = logging.getLogger("baskets.news")
BEFORE = timedelta(hours=1)  # the opening
TRIES = 3
AT_ONCE = 4


def due(market: Currency, last: dict[str, Any] | None, now: datetime) -> bool:
    there = now.astimezone(ZoneInfo(market.timezone))
    opens = datetime.combine(there.date(), time.fromisoformat(market.hours[0]), there.tzinfo)
    if there.weekday() >= 5 or there < opens - BEFORE:
        return False
    if last is None or last["day"] < there.date():
        return True
    return bool(last["error"]) and last["tries"] < TRIES


def read_all(store: Store, ask: Ask, now: datetime) -> set[int]:
    """Every held stock that is due. Returns the baskets in which something changed."""
    todo = []
    for b in store.baskets():
        home, known, looked = currencies()[b["currency"]], store.assets(b["id"]), store.news(b["id"])
        rows, _ = overview.assets(store.events(b["id"]), store.prices(b["id"]), home.today())
        for s in (x["symbol"] for x in rows):
            market = place(home, s)[0]
            if known[s].kind.lower() == "stock" and due(market, looked.get(s), now):
                todo.append((b, s, market, looked.get(s)))

    def one(x: tuple[dict[str, Any], str, Currency, dict[str, Any] | None]) -> int | None:
        try:
            return x[0]["id"] if _read(store, ask, *x, now) else None
        except Exception:
            log.exception("the news of %s was not read", x[1])
            return None

    with ThreadPoolExecutor(AT_ONCE) as pool:
        return {i for i in pool.map(one, todo) if i is not None}


def _read(
    store: Store,
    ask: Ask,
    b: dict[str, Any],
    s: str,
    market: Currency,
    last: dict[str, Any] | None,
    now: datetime,
) -> bool:
    i, day = b["id"], now.astimezone(ZoneInfo(market.timezone)).date()
    case = store.cases(i).get(s)
    seen = [d for d in (last and last["heard"], case and case.day) if d]
    asked = news.prompt(
        f"{s} ({store.assets(i)[s].name or 'name unknown'})",
        market.market,
        str(day),
        str(max(seen)) if seen else "none, so take the last 7 days",
        [e.note for e in store.events(i) if e.kind == "buy" and e.symbol == s and e.note],
        case.wrong_if if case else "",
        [case.summary, *case.news] if case else [],
        b["bio"],
        strategy.words(store.strategy(i)),
    )
    try:
        said = news.QUESTION.put(ask, asked)
    except Exception as e:
        log.warning("%s: no news: %s", s, e)
        store.save_news(i, s, day, None, str(e) or repr(e))
        return store.news(i)[s]["tries"] >= TRIES
    # a check or the user may have changed the case while Claude read: then that is the newer one
    changed = said["verdict"] != "nothing" and store.cases(i).get(s) == case and s in store.assets(i)
    if changed:
        store.save_cases(i, {s: hear(case, said, currencies()[b["currency"]].today())})
    store.save_news(i, s, day, said, "")
    return changed or bool(last and last["error"])
