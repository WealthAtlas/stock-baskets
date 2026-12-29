"""Finding stocks for one basket: its rules, and the scan that runs in the background.

Claude reads the bio and the names of what is held, and turns them into a few searches, each from another angle. The market is screened by each, and
`business.ranking` scores all that was read, with the basket's own stocks. Claude takes what is not what the bio asks for out of the best, and checks a
shortlist and what is held on the web, each stock once. `business.plan` then says what to sell, buy and hold, and Claude compares the whole.
When Claude fails after the searches there is still a plan, and it says what was not checked.
"""

import hashlib
import json
import logging
import math
import threading
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from baskets.advisor import belongs, comparison, holding, opinion, rules
from baskets.business import overview, plan
from baskets.business.changes import Refused
from baskets.business.growth import Event
from baskets.business.ranking import (
    Basket,
    Candidate,
    Limits,
    Row,
    correlation,
    in_turns,
    returns,
    score,
    shortlist,
    volatility,
)
from baskets.technical import claude, settings, yahoo
from baskets.technical.config import currencies, place, yahoo_symbol
from baskets.technical.store import Store

log = logging.getLogger("baskets.finder")
AT_ONCE = 8  # questions to Claude
TRIES = 3  # at searches that let enough companies pass
ENOUGH = 3  # companies that pass, for each stock wanted
BEST = 30  # of the best that Claude is asked about: do they belong?
TOGETHER = 15  # of them in one question, so that a failure loses few
ABOUT = 300  # letters of what a company does, for the question which ones belong
SHORT, LONG = 6, 20  # the shortest and the longest shortlist
SPARE = 1.5  # stocks on it for each free place
ALIKE = 0.6  # a correlation worth telling Claude


class Limit(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    field: str
    min: float | None = None
    max: float | None = None
    why: str = ""  # Claude's, from the bio


class Angle(BaseModel):
    """One search. A stock in one of the sectors or one of the industries passes, when it passes every filter; both empty: all."""

    model_config = ConfigDict(extra="forbid")
    name: str = "Your filters"
    why: str = ""
    filters: list[Limit] = []
    sectors: list[str] = []
    industries: list[str] = []

    def asked_of_yahoo(self) -> tuple[list[dict[str, Any]], list[str], list[str]]:
        return [f.model_dump() for f in self.filters], self.sectors, self.industries


class Rules(BaseModel):
    """What belongs in the basket, how many stocks, and the limits, in % of the basket."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    from_bio: bool = (
        True  # Claude sets the searches when a scan starts; False: they are the user's own, one search
    )
    angles: list[Angle] = []
    stocks: int = Field(default=10, ge=1, le=30)
    max_share: float = Field(default=20, gt=0, le=100)
    max_sector: float = Field(default=35, gt=0, le=100)
    min_cash: float = Field(default=5, ge=0, lt=100)
    not_covered: list[str] = []  # what the bio asks and no filter can check
    made_for: str = ""  # the bio and the holdings that Claude's searches were made for: see `mark`

    @model_validator(mode="before")
    @classmethod
    def one_search(cls, x: Any) -> Any:
        """Filters, sectors and industries by themselves are one search: the user's own come so, and those saved before there were several."""
        parts = ("filters", "sectors", "industries")
        if not isinstance(x, dict) or not any(k in x for k in parts):
            return x
        found = {k: x[k] for k in parts if x.get(k)}
        rest = {k: v for k, v in x.items() if k not in parts}
        return {**rest, "angles": [found] if found else []}


def rules_of(store: Store, basket_id: int) -> Rules:
    return Rules(**(store.rules(basket_id) or {}))


def save_rules(store: Store, basket: dict[str, Any], given: Rules) -> None:
    """What was not given stays as it was. With `from_bio` the searches stay Claude's."""
    old = rules_of(store, basket["id"])
    names = given.model_fields_set - {"not_covered", "made_for"}
    x = old.model_copy(update={k: getattr(given, k) for k in names})
    if x.from_bio:
        kept = old if old.from_bio else Rules()
        x = x.model_copy(
            update={"angles": kept.angles, "not_covered": kept.not_covered, "made_for": kept.made_for}
        )
    else:
        own = x.angles if "angles" in names or not old.from_bio else []
        x = x.model_copy(update={"angles": own, "not_covered": [], "made_for": ""})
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
    if not r.angles:
        raise Refused(
            "Add a filter, a sector or an industry first: the scan needs to know what belongs in this basket"
        )
    for a in r.angles:
        yahoo.query(home, *a.asked_of_yahoo())


def book(events: Sequence[Event]) -> str:
    """Changes with every trade and every move of money: a plan made for another one is out of date."""
    text = json.dumps([[e.id, str(e.day), e.kind, e.symbol, e.quantity, e.amount] for e in events])
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def mark(bio: str, held: list[str]) -> str:
    """The same bio and holdings keep their filters, so that a scan of the next day can be compared with this one."""
    text = json.dumps([bio, sorted(held), rules.QUESTION.version])
    return hashlib.sha256(text.encode()).hexdigest()[:16]


@dataclass
class Market:
    """All that one scan read, and what Claude said of it. Everything goes by the screener's symbol."""

    about: dict[str, Any]  # what the page shows beside the plan
    bio: str
    names: dict[str, str]  # of the basket's own stocks
    assets: dict[str, dict[str, Any]]  # what is held, as `overview.assets` has it
    notes: dict[str, list[str]]  # of the buys of what is held
    cash: float
    value: float | None
    rules: Rules
    found: dict[str, Candidate]
    rows: list[Row]  # the best score first
    opinions: dict[str, dict[str, Any]] = field(default_factory=dict)  # of what could be bought
    checks: dict[str, dict[str, Any]] = field(default_factory=dict)  # of what is held
    errors: dict[str, str] = field(default_factory=dict)  # why there is no answer on a stock
    foreign: dict[str, str] = field(default_factory=dict)  # not what the bio asks for, and why

    def __post_init__(self) -> None:
        self.by = {r.symbol: r for r in self.rows}
        self.moves = {s: returns(c.closes) for s, c in self.found.items() if c.closes}

    def holdings(self) -> list[plan.Holding]:
        out = []
        for s, a in self.assets.items():
            r = self.by.get(s)
            out.append(
                plan.Holding(
                    symbol=s,
                    name=(r and r.name) or self.names[s],
                    sector=r.sector if r else "",
                    quantity=a["quantity"],
                    value=a["value"],
                    growth=a["growth"],
                    price=r.price if r else None,
                    volatility=r.measures["volatility"] if r else None,
                    score=r.score if r else None,
                    problem=r.problem if r else "Not scored: Yahoo's screener has no data for it here",
                    results=r.results if r else "",
                    check=self.checks.get(s),
                    check_error=self.errors.get(s, ""),
                )
            )
        return out

    def against(self) -> dict[str, str]:
        """What may not be picked, and why."""
        out = {s: f"Not for this basket: {why}" for s, why in self.foreign.items()}
        return out | {
            s: f"Claude: {o['summary']}" for s, o in self.opinions.items() if o["verdict"] == "skip"
        }

    def told(self, s: str) -> dict[str, Any]:
        """What Claude hears of a stock from code. Never a quantity, cost, growth or amount."""
        r = self.by.get(s)
        if not r:
            return {"symbol": s, "name": self.names[s], "figures": "unknown"}
        out: dict[str, Any] = {"symbol": s, "name": r.name, "sector": r.sector, "price": r.price}
        out |= {"score": r.score, "results_expected": self.found[s].figures.get("results_expected")}
        for k in ("scores", "measures"):
            out[k] = {name: None if y is None else round(y, 1) for name, y in getattr(r, k).items()}
        return out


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
                if r.from_bio:
                    r = self.from_bio(basket, r, list(self.held(basket).values()), step)
                market = self.read(basket, r, step)
            if market.bio:
                self.take_out(market, step)
            fits = Basket({s: self.sector(market, s) for s in market.assets}, r.stocks)
            size = min(LONG, max(SHORT, math.ceil(SPARE * fits.places)))
            chosen = {x.symbol for x in shortlist(market.rows, fits, market.moves, size, market.against())}
            could_buy = [x for x in market.rows if x.symbol in chosen or x.own]
            self.check_all(basket, market, could_buy, step)
            made = plan.propose(
                market.holdings(),
                could_buy,
                market.moves,
                market.against(),
                market.cash,
                market.value,
                plan.Bounds(r.stocks, r.max_share, r.max_sector, r.min_cash),
            )
            scan = self.scan(market, made)
            i = self.store.save_scan(basket["id"], scan)
            step("Claude compares all of them")
            try:
                scan["comparison"] = self.compare(market, made, could_buy)
            except Exception as e:
                log.warning("%s: no comparison: %s", basket["name"], e)
                scan["comparison_error"] = str(e)
            self.store.save_scan(basket["id"], scan, i)
            self.tell(basket["name"], market, made)
        except Exception as e:
            log.exception("the scan of basket %s", basket["id"])
            error = str(e) or repr(e)
        self.jobs[basket["id"]] = {"running": False, "step": "", "error": error}

    @staticmethod
    def sector(market: Market, symbol: str) -> str:
        return market.by[symbol].sector if symbol in market.by else ""

    @staticmethod
    def tell(name: str, market: Market, made: plan.Plan) -> None:
        for s, why in market.foreign.items():
            log.info("%s: %s left out, not for this basket: %s", name, s, why)
        for s, o in (market.opinions | market.checks).items():
            log.info("%s: Claude on %s, %s: %s", name, s, o["verdict"], o["summary"])
        for x in made.lines:
            log.info("%s: plan for %s, %s: %s", name, x.symbol, x.verdict, x.reason)
        log.info("%s: scan finished, %s stocks in the plan", name, len(made.lines))

    @staticmethod
    def scan(market: Market, made: plan.Plan) -> dict[str, Any]:
        """As it is saved."""
        own = {s: a["symbol"] for s, a in market.assets.items()}

        def said(s: str) -> dict[str, Any]:
            r = market.by.get(s)
            return {
                "opinion": market.opinions.get(s) or market.checks.get(s),
                "opinion_error": market.errors.get(s, ""),
                "angles": r.angles if r else [],
            }

        return {
            **market.about,
            "checked": len(market.opinions) + len(market.checks),
            "to_buy": sum(x.amount or 0 for x in made.lines if x.verdict in ("buy", "more")),
            "plan": [{**asdict(x), "held_as": own.get(x.symbol, ""), **said(x.symbol)} for x in made.lines],
            "now": asdict(made.now),
            "after": asdict(made.after),
            "comparison": None,
            "comparison_error": "",
            "stocks": [
                {
                    **asdict(r),
                    **said(r.symbol),
                    "results_expected": market.found[r.symbol].figures.get("results_expected"),
                }
                for r in market.rows
            ],
        }

    def ask(
        self, prompt: str, system: str, schema: dict[str, Any], search: bool
    ) -> tuple[dict[str, Any], int]:
        s = settings.load(self.store)
        return claude.ask(prompt, system, schema, search, s.command, s.model, s.effort)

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
            angles, wrong, passed = [], [], set[str]()
            for x in rules.usable(answer):
                angle = Angle(**x)
                try:
                    passed |= set(yahoo.screen(c, *angle.asked_of_yahoo())[1])
                    angles.append(angle)
                except Refused as e:  # a figure or sector that doesn't exist
                    wrong.append(f"{angle.name}: {e}")
            if angles and (best is None or len(passed) > best[0]):
                new = {"angles": angles, "not_covered": answer["not_covered"], "made_for": made_for}
                best = len(passed), r.model_copy(update=new)
            if angles and len(passed) >= ENOUGH * r.stocks:
                break
            if angles:
                step(f"Only {len(passed)} companies pass. Claude widens the searches")
                wrong.append(f"only {len(passed)} companies pass in all. Widen it, or drop a filter")
            tried.append((answer, ". ".join(wrong) or "there was no search in it"))
        if best is None:
            raise RuntimeError("Claude's filters could not be used. Try again, or set them yourself")
        self.store.save_rules(basket["id"], best[1].model_dump())
        return best[1]

    def take_out(self, market: Market, step: Callable[[str], None]) -> None:
        """Fills `market.foreign` from the best new stocks. A failure loses nothing: the shortlist is still checked."""
        best = [r.symbol for r in in_turns(market.rows)[:BEST]]
        if not best:
            return
        step(f"Claude looks which of the best {len(best)} are what the bio asks for")
        told = [
            {
                "symbol": s,
                "name": market.by[s].name,
                "industry": market.found[s].figures.get("industry"),
                "does": (market.found[s].figures.get("business") or "")[:ABOUT],
            }
            for s in best
        ]
        held = [f"{market.names[s]} ({s})" for s in market.assets]

        def one(some: list[dict[str, Any]]) -> None:
            try:
                answer = belongs.QUESTION.put(self.ask, belongs.prompt(market.bio, held, some))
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
        held = {yahoo_symbol(c, x["symbol"]): x for x in rows}
        ever = {e.symbol for e in events if e.kind == "buy"}
        own = {yahoo_symbol(c, s): s for s in known if s not in ever}

        step(f"Screening {c.market}")
        angles: dict[str, list[str]] = {}
        about_angles = []
        for a in r.angles:
            total, symbols = yahoo.screen(c, *a.asked_of_yahoo())
            angles[a.name] = [*angles.get(a.name, []), *symbols]
            about_angles.append({**a.model_dump(), "passed": total})
        screened = share_out(list(angles.values()), yahoo.MOST)
        if not screened and not held and not own:
            raise Refused("No stock passes these filters. Loosen one")
        # the basket's own are scored too, whether or not they pass; only stocks can be known to Yahoo
        mine = {**{s: x["symbol"] for s, x in held.items()}, **own}
        extra = [s for s, name in mine.items() if s not in screened and known[name].kind.lower() == "stock"]
        wanted = [*screened, *extra]
        step(f"Reading {len(wanted)} companies")
        found = (
            yahoo.candidates(c, wanted, lambda n: step(f"Read {n} of {len(wanted)} companies"))
            if wanted
            else []
        )
        # a refusal must not look like a poor market
        if len([x for x in found if x.closes and x.symbol in screened]) * 2 < len(screened):
            raise RuntimeError(
                f"Yahoo gave data for only {len(found)} of {len(wanted)} companies. Try again later"
            )
        try:
            compared = yahoo.index_closes([i["symbol"] for i in basket["indexes"]])
        except Exception as e:  # only for a figure beside the plan
            log.warning("no prices of the indexes: %r", e)
            compared = {}

        scored = score(found, held.keys(), own.keys(), Limits(c.min_turnover), today)
        for x in scored:
            x.angles = [name for name, symbols in angles.items() if x.symbol in symbols]
        read = {x.symbol for x in found}
        about = {
            "at": datetime.now(UTC).isoformat(timespec="seconds"),
            "day": str(today),
            "book": book(events),
            "rules": r.model_dump(),
            "angles": about_angles,
            "read": len(found),
            "cash": now["cash"],
            "value": now["value"],
            "unpriced": [x["symbol"] for x in rows if x["value"] is None],
            "bio_error": "",
            "not_compared": [name for s, name in mine.items() if s not in read],
            "indexes": [
                {
                    "name": i["name"],
                    "volatility": volatility(list(returns(compared.get(i["symbol"], {})).values())),
                }
                for i in basket["indexes"]
            ],
        }
        return Market(
            about=about,
            bio=basket["bio"],
            names={s: known[name].name or name for s, name in mine.items()},
            assets=held,
            notes={
                s: [e.note for e in events if e.kind == "buy" and e.symbol == x["symbol"] and e.note]
                for s, x in held.items()
            },
            cash=now["cash"],
            value=now["value"],
            rules=r,
            found={x.symbol: x for x in found},
            rows=scored,
        )

    def check_all(
        self, basket: dict[str, Any], market: Market, could_buy: list[Row], step: Callable[[str], None]
    ) -> None:
        """Each stock once, on the web: does something speak against buying it, or does the reason for holding it still stand?"""
        todo = [*market.assets, *(r.symbol for r in could_buy)]
        ready, count = 0, threading.Lock()
        home, day = currencies()[basket["currency"]], market.about["day"]
        step(f"Claude checks {len(todo)} stocks: {', '.join(todo)}")

        def one(s: str) -> None:
            nonlocal ready
            told = market.told(s)  # these search the web: never amounts
            try:
                if s in market.assets:
                    where = place(home, market.assets[s]["symbol"])[0].market
                    asked = holding.prompt(told, market.notes[s], market.bio, where, day)
                    market.checks[s] = holding.QUESTION.put(self.ask, asked)
                else:
                    asked = opinion.prompt(told, market.bio, home.market, day)
                    market.opinions[s] = opinion.QUESTION.put(self.ask, asked)
            except Exception as e:
                log.warning("no answer on %s: %s", s, e)
                market.errors[s] = str(e)
            with count:
                ready += 1
                step(f"Claude checked {ready} of {len(todo)} stocks")

        with ThreadPoolExecutor(AT_ONCE) as pool:
            list(pool.map(one, todo))

    def compare(self, market: Market, made: plan.Plan, could_buy: list[Row]) -> dict[str, Any]:
        verdicts = {x.symbol: x.verdict for x in made.lines}
        skipped = market.against()
        new = [r.symbol for r in could_buy if r.symbol not in skipped]
        both = [*market.assets, *new]
        if len(both) < 2:
            raise RuntimeError("There are not two stocks to compare")
        told = []
        for s in both:
            answer = market.checks.get(s) or market.opinions.get(s)
            told.append(
                {
                    **market.told(s),
                    "held": s in market.assets,
                    "found_by": market.by[s].angles if s in market.by else [],
                    "check": {k: v for k, v in answer.items() if k not in ("sources", "version")}
                    if answer
                    else "not checked",
                    "plan": verdicts.get(s, "not picked"),
                }
            )
        alike = []
        with_moves = [s for s in both if s in market.moves]
        for i, a in enumerate(with_moves):
            for b in with_moves[i + 1 :]:
                x = correlation(market.moves[a], market.moves[b])
                if x is not None and x > ALIKE:
                    alike.append((x, f"{a} and {b} {x:.2f}"))
        pairs = [text for _, text in sorted(alike, reverse=True)[:20]]
        answer = comparison.QUESTION.put(self.ask, comparison.prompt(market.bio, told, pairs))
        return comparison.usable(answer, set(market.assets), set(new))


def share_out(lists: list[list[str]], most: int) -> list[str]:
    """An equal part of each list, from its start; what one leaves goes to the others."""
    out: dict[str, None] = {}
    left = [iter(x) for x in lists]
    while left and len(out) < most:
        for x in list(left):
            new = next((s for s in x if s not in out), None)
            if new is None:
                left.remove(x)
            elif len(out) < most:
                out[new] = None
    return list(out)
