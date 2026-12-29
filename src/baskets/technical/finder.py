"""Finding stocks for one basket: its rules, and the scan that runs in the background.

Claude reads the bio and the names of what is held, and turns them into filters. The whole market is screened by them, and Claude takes out what is not what the
bio asks for. `business.ranking` scores the rest and picks. Then Claude checks each pick on the web. One that it says to skip is taken out,
the code picks again, and Claude checks only the new ones, until nothing is skipped. When Claude fails after the filters there is still
a full list, and it says what was not checked.
"""

import hashlib
import json
import logging
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
from datetime import UTC, date, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from baskets.advisor import belongs, opinion, rules
from baskets.business import overview
from baskets.business.changes import Refused
from baskets.business.ranking import Basket, Candidate, Limits, rank
from baskets.technical import claude, settings, yahoo
from baskets.technical.config import currencies, yahoo_symbol
from baskets.technical.store import Store

log = logging.getLogger("baskets.finder")
AT_ONCE = 4  # questions to Claude
MOST_CHECKS = 24  # in one scan
TRIES = 3  # at filters that let enough companies pass
ENOUGH = 3  # companies that pass, for each stock wanted
TOGETHER = (
    40  # companies in one question about what belongs: all in one take minutes, and may be lost together
)
ABOUT = 300  # letters of what a company does, for the question which ones belong


class Limit(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    field: str
    min: float | None = None
    max: float | None = None
    why: str = ""  # Claude's, from the bio


class Rules(BaseModel):
    """What belongs in the basket, how many stocks, and the most in one of them (%)."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    from_bio: bool = (
        True  # Claude sets filters and sectors when a scan starts; False: they are the user's own
    )
    filters: list[Limit] = []
    sectors: list[str] = []  # a stock in one of these or one of the industries passes; both empty: all
    industries: list[str] = []
    stocks: int = Field(default=10, ge=1, le=30)
    max_share: float = Field(default=20, gt=0, le=100)
    not_covered: list[str] = []  # what the bio asks and no filter can check
    made_for: str = ""  # the bio and the holdings that Claude's filters were made for: see `mark`


def rules_of(store: Store, basket_id: int) -> Rules:
    return Rules(**(store.rules(basket_id) or {}))


def save_rules(store: Store, basket: dict[str, Any], x: Rules) -> None:
    """With `from_bio` the filters stay Claude's: only the numbers are the user's."""
    if x.from_bio:
        old = rules_of(store, basket["id"])
        kept = old if old.from_bio else Rules()
        x = kept.model_copy(update={"stocks": x.stocks, "max_share": x.max_share})
    else:
        x = x.model_copy(update={"not_covered": [], "made_for": ""})
    check(basket, x)
    store.save_rules(basket["id"], x.model_dump())


def check(basket: dict[str, Any], r: Rules) -> None:
    home = currencies()[basket["currency"]]
    if home.code not in basket["markets"]:
        raise Refused(f"Scans search only {home.market} for now, and this basket doesn't buy there")
    if r.from_bio:
        if not basket["bio"]:
            raise Refused("This basket has no bio. Write what it is after, or set the filters yourself")
        return
    if not r.filters and not r.sectors and not r.industries:
        raise Refused(
            "Add a filter, a sector or an industry first: the scan needs to know what belongs in this basket"
        )
    yahoo.query(currencies()[basket["currency"]], *asked_of_yahoo(r))


def asked_of_yahoo(r: Rules) -> tuple[list[dict[str, Any]], list[str], list[str]]:
    return [f.model_dump() for f in r.filters], r.sectors, r.industries


def mark(bio: str, held: list[str]) -> str:
    """The same bio and holdings keep their filters, so that a scan of the next day can be compared with this one."""
    text = json.dumps([bio, sorted(held), rules.QUESTION.version])
    return hashlib.sha256(text.encode()).hexdigest()[:16]


@dataclass
class Market:
    """All that one scan read, so that it can pick again without reading again."""

    about: dict[str, Any]  # what the page shows beside the stocks
    found: list[Candidate]
    fit: Basket
    limits: Limits
    today: date
    opinions: dict[str, dict[str, Any]] = field(default_factory=dict)
    errors: dict[str, str] = field(default_factory=dict)  # why there is no opinion
    foreign: dict[str, str] = field(default_factory=dict)  # not what the bio asks for, and why

    def pick(self) -> dict[str, Any]:
        """The scan as it is saved. A stock that Claude said to skip is not picked."""
        against = {s: f"Not for this basket: {why}" for s, why in self.foreign.items()}
        against |= {s: f"Claude: {o['summary']}" for s, o in self.opinions.items() if o["verdict"] == "skip"}
        held = {c.symbol: c.closes for c in self.found if c.symbol in self.fit.held}
        rows = rank(self.found, self.fit, held, self.limits, self.today, against)
        results = {c.symbol: c.figures.get("results_expected") for c in self.found}
        return {
            **self.about,
            "invested": sum(x.amount or 0 for x in rows),
            "checked": len(self.opinions),
            "stocks": [
                {
                    **asdict(x),
                    "opinion": self.opinions.get(x.symbol),
                    "opinion_error": self.errors.get(x.symbol, ""),
                    "results_expected": results[x.symbol],
                }
                for x in rows
            ],
        }


class Finder:
    def __init__(self, store: Store) -> None:
        self.store = store
        self.jobs: dict[int, dict[str, Any]] = {}  # by basket: how far its scan is, or why it failed
        self._lock = threading.Lock()  # guards `jobs`
        self._one_at_a_time = threading.Lock()  # Yahoo refuses who asks too much

    def start(self, basket_id: int) -> None:
        basket = self.store.basket(basket_id)
        assert basket
        r = rules_of(self.store, basket_id)
        check(basket, r)
        with self._lock:
            if self.jobs.get(basket_id, {}).get("running"):
                raise Refused("A scan of this basket is running already")
            self.jobs[basket_id] = {"running": True, "step": "Waiting for another scan", "error": ""}
        threading.Thread(target=self._run, args=(basket, r), daemon=True).start()

    def _run(self, basket: dict[str, Any], r: Rules) -> None:
        def step(text: str) -> None:
            self.jobs[basket["id"]] = {"running": True, "step": text, "error": ""}
            if not text.startswith(("Read ", "Claude checked")):  # progress, not a step
                log.info("%s: %s", basket["name"], text)

        error = ""
        try:
            with self._one_at_a_time:
                held = self.held(basket)
                if r.from_bio:
                    r = self.from_bio(basket, r, list(held.values()), step)
                market = self.read(basket, r, step)
            if basket["bio"]:
                self.take_out(basket, market, list(held.values()), step)
            scan = market.pick()
            i = self.store.save_scan(basket["id"], scan)
            while new := self.unchecked(market, scan):
                self.ask_claude(basket, market, new, step)
                scan = market.pick()
                self.store.save_scan(basket["id"], scan, i)
            for s, why in market.foreign.items():
                log.info("%s: %s left out, not for this basket: %s", basket["name"], s, why)
            for s, o in market.opinions.items():
                log.info("%s: Claude on %s, %s: %s", basket["name"], s, o["verdict"], o["summary"])
            picked = ", ".join(x["symbol"] for x in scan["stocks"] if x["picked"])
            log.info("%s: scan finished, picked %s", basket["name"], picked or "nothing")
        except Exception as e:
            log.exception("the scan of basket %s", basket["id"])
            error = str(e) or repr(e)
        self.jobs[basket["id"]] = {"running": False, "step": "", "error": error}

    def ask(
        self, prompt: str, system: str, schema: dict[str, Any], search: bool
    ) -> tuple[dict[str, Any], int]:
        s = settings.load(self.store)
        return claude.ask(prompt, system, schema, search, s.model, s.effort)

    def held(self, basket: dict[str, Any]) -> dict[str, str]:
        """What is held now, by its symbol in the basket: a name for Claude. Never quantities or amounts."""
        events, prices = self.store.events(basket["id"]), self.store.prices(basket["id"])
        rows, _ = overview.assets(events, prices, currencies()[basket["currency"]].today())
        known = self.store.assets(basket["id"])
        return {x["symbol"]: f"{known[x['symbol']].name or 'name unknown'} ({x['symbol']})" for x in rows}

    def from_bio(
        self, basket: dict[str, Any], r: Rules, held: list[str], step: Callable[[str], None]
    ) -> Rules:
        """Claude's filters for the bio and what is held, tried on the market until enough companies pass, and saved."""
        made_for = mark(basket["bio"], held)
        if r.made_for == made_for:
            return r
        c = currencies()[basket["currency"]]
        about = {k: text for k, (_, text) in yahoo.FIELDS.items()}
        step("Claude reads the bio and what you hold")
        best: tuple[int, Rules] | None = None
        tried: list[tuple[dict[str, Any], str]] = []
        for _ in range(TRIES):
            asked = rules.prompt(basket["bio"], held, c.market, c.code, about, yahoo.industries(), tried)
            answer = rules.QUESTION.put(self.ask, asked)
            found = r.model_copy(
                update={
                    "filters": [Limit(**f) for f in rules.usable(answer)],
                    "sectors": answer["sectors"],
                    "industries": answer["industries"],
                    "not_covered": answer["not_covered"],
                    "made_for": made_for,
                }
            )
            try:
                passed, _symbols = yahoo.screen(c, *asked_of_yahoo(found))
            except Refused as e:  # a figure or sector that doesn't exist
                tried.append((answer, str(e)))
                continue
            if best is None or passed > best[0]:
                best = passed, found
            if passed >= ENOUGH * r.stocks:
                break
            step(f"Only {passed} companies pass. Claude widens the filters")
            tried.append((answer, f"only {passed} companies pass. Widen it, or drop a filter"))
        if best is None:
            raise RuntimeError("Claude's filters could not be used. Try again, or set them yourself")
        self.store.save_rules(basket["id"], best[1].model_dump())
        return best[1]

    def take_out(
        self, basket: dict[str, Any], market: Market, held: list[str], step: Callable[[str], None]
    ) -> None:
        """Fills `market.foreign`. A failure loses nothing: each pick is still checked."""
        scored = [x["symbol"] for x in market.pick()["stocks"] if x["score"] is not None and not x["held"]]
        if not scored:
            return
        step(f"Claude looks which of {len(scored)} companies are what the bio asks for")
        figures = {x.symbol: x.figures for x in market.found}
        told = [
            {
                "symbol": s,
                "name": figures[s].get("name"),
                "industry": figures[s].get("industry"),
                "does": (figures[s].get("business") or "")[:ABOUT],
            }
            for s in scored
        ]

        def one(some: list[dict[str, Any]]) -> None:
            try:
                answer = belongs.QUESTION.put(self.ask, belongs.prompt(basket["bio"], held, some))
                asked = {x["symbol"] for x in some}
                market.foreign |= {s: why for s, why in belongs.left_out(answer).items() if s in asked}
            except Exception as e:
                log.warning("%s companies were not compared with the bio: %s", len(some), e)
                market.about["bio_error"] = str(e)

        with ThreadPoolExecutor(AT_ONCE) as pool:
            list(pool.map(one, [told[i : i + TOGETHER] for i in range(0, len(told), TOGETHER)]))

    def read(self, basket: dict[str, Any], r: Rules, step: Callable[[str], None]) -> Market:
        c, today = currencies()[basket["currency"]], currencies()[basket["currency"]].today()
        events, prices = self.store.events(basket["id"]), self.store.prices(basket["id"])
        now = overview.summary(events, prices, {}, today)
        known = self.store.assets(basket["id"])
        rows, _ = overview.assets(events, prices, today)
        held = {yahoo_symbol(c, x["symbol"]): x["symbol"] for x in rows}

        step(f"Screening {c.market}")
        total, symbols = yahoo.screen(c, *asked_of_yahoo(r))
        if not symbols:
            raise Refused("No stock passes these filters. Loosen one")
        # what is held is scored too, whether or not it passes; only stocks can be known to Yahoo
        extra = [s for s, own in held.items() if s not in symbols and known[own].kind.lower() == "stock"]
        wanted = [*symbols, *extra]
        step(f"Reading {len(wanted)} companies")
        found = yahoo.candidates(c, wanted, lambda n: step(f"Read {n} of {len(wanted)} companies"))
        # a refusal must not look like a poor market
        if len([x for x in found if x.closes]) * 2 < len(wanted):
            raise RuntimeError(
                f"Yahoo gave data for only {len(found)} of {len(wanted)} companies. Try again later"
            )

        by_symbol: dict[str, Candidate] = {x.symbol: x for x in found}
        fit = Basket(
            {s: by_symbol[s].figures.get("sector") or "" if s in by_symbol else "" for s in held},
            now["cash"],
            now["value"],
            r.stocks,
            r.max_share,
        )
        about = {
            "at": datetime.now(UTC).isoformat(timespec="seconds"),
            "day": str(today),
            "rules": r.model_dump(),
            "passed": total,
            "read": len(found),
            "cash": now["cash"],
            "bio_error": "",
            "not_compared": [held[s] for s in held if s not in by_symbol],
        }
        return Market(about, found, fit, Limits(c.min_turnover), today)

    def unchecked(self, market: Market, scan: dict[str, Any]) -> list[dict[str, Any]]:
        """The picks that Claude was not asked about yet. One that failed is not asked again."""
        done = market.opinions.keys() | market.errors.keys()
        new = [x for x in scan["stocks"] if x["picked"] and x["symbol"] not in done]
        return new[: MOST_CHECKS - len(done)]

    def ask_claude(
        self, basket: dict[str, Any], market: Market, picks: list[dict[str, Any]], step: Callable[[str], None]
    ) -> None:
        ready, names = 0, ", ".join(x["symbol"] for x in picks)
        step(f"Claude checks {names}")

        def one(x: dict[str, Any]) -> None:
            nonlocal ready
            # this one searches the web: never amounts or what is held
            told = {k: x[k] for k in ("symbol", "name", "sector", "price", "score", "results_expected")}
            for k in ("scores", "measures"):
                told[k] = {name: None if y is None else round(y, 1) for name, y in x[k].items()}
            where = currencies()[basket["currency"]].market
            try:
                asked = opinion.prompt(told, basket["bio"], where, market.about["day"])
                market.opinions[x["symbol"]] = opinion.QUESTION.put(self.ask, asked)
            except Exception as e:
                log.warning("no opinion on %s: %s", x["symbol"], e)
                market.errors[x["symbol"]] = str(e)
            ready += 1
            step(f"Claude checked {ready} of {names}")

        with ThreadPoolExecutor(AT_ONCE) as pool:
            list(pool.map(one, picks))
