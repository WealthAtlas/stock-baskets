"""Finding stocks for one basket: its rules, and the scan that runs in the background. And the analysis of what is in it, without a scan.

Claude reads the bio, the strategy and the names of what is held, and turns them into a few searches, each from another angle. Every market of the basket is
screened by each, and `business.ranking` scores all that was read, with the basket's own stocks. Claude takes what is not what the bio asks for out of the
best, checks a shortlist and what is held on the web, each stock once, and then says side by side how much of the basket each deserves.
What it finds is saved as the case of each stock; `today.py` works out what to do from it, every day, without another scan.
"""

import hashlib
import json
import logging
import math
import re
import threading
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from baskets.advisor import belongs, comparison, holding, opinion, rules, strategy
from baskets.business import overview, plan
from baskets.business.case import PRICES, Case, checked, follow, reached
from baskets.business.changes import Refused
from baskets.business.ranking import (
    Basket,
    Candidate,
    Row,
    correlation,
    in_turns,
    measures,
    pick,
    price_levels,
    returns,
    score,
    sector_medians,
    shortlist,
    usual,
    volatility,
)
from baskets.technical import claude, prices, settings, today, yahoo
from baskets.technical.config import (
    Currency,
    currencies,
    markets,
    own_symbol,
    place,
    stock_script,
    yahoo_symbol,
)
from baskets.technical.store import Asset, Store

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
STALE = timedelta(days=7)  # after this the page asks for a new analysis
FORMAT = 2  # of a saved scan: the page can't show earlier ones
# what Claude hears of a stock beside its scores
FIGURES: tuple[str, ...] = (
    "pe",
    "forward_pe",
    "pb",
    "ev_to_ebitda",
    "cash_yield",
    "dividend_yield",
    "roe",
    "operating_margin",
    "net_margin",
    "debt_to_equity",
)
FIGURES += ("sales_growth_quarter", "profit_growth_quarter", "market_cap", "results_expected")
COMPARED = ("pe", "pb", "ev_to_ebitda", "roe", "operating_margin")  # with the median of the sector
PATH = (
    "return_12m",
    "return_6m",
    "change_3m",
    "change_1m",
    "above_200d",
    "above_50d",
    "under_52w_high",
    "volatility",
    "usual_daily_move",
)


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

    def asked_of_yahoo(self, rate: float = 1) -> tuple[list[dict[str, Any]], list[str], list[str]]:
        """`rate`: what one unit of the market's money is worth in the basket's, in which the filters are."""
        out = [f.model_dump() for f in self.filters]
        for f in out:
            if f["field"] == "market_cap":
                f |= {k: f[k] / rate for k in ("min", "max") if f[k] is not None}
        return out, self.sectors, self.industries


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
    part_shares: bool = False  # the user's broker sells parts of a share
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


def mark(bio: str, how: str, where: list[str], held: list[str]) -> str:
    """The same bio, strategy, markets and holdings keep their filters, so that a scan of the next day can be compared with this one."""
    text = json.dumps([bio, how, sorted(where), sorted(held), rules.QUESTION.version])
    return hashlib.sha256(text.encode()).hexdigest()[:16]


@dataclass
class Market:
    """All that one scan read, and what Claude said of it. Everything goes by the screener's symbol."""

    about: dict[str, Any]  # what the page shows beside the stocks
    basket: dict[str, Any]
    strategy: dict[str, Any]
    own: dict[str, str]  # the basket's own stocks: their symbol in it
    names: dict[str, str]
    held: set[str]
    notes: dict[str, list[str]]  # of the buys of what is held
    cases: dict[str, Case]  # as they were before
    rates: dict[str, float]  # what one unit of a currency is worth in the basket's
    found: dict[str, Candidate]
    rows: list[Row]  # the best score first
    today: date
    answers: dict[str, dict[str, Any]] = field(default_factory=dict)  # of the check of each stock
    errors: dict[str, str] = field(default_factory=dict)  # why there is no answer on a stock
    foreign: dict[str, str] = field(default_factory=dict)  # not what the bio asks for, and why
    shares: dict[str, dict[str, Any]] = field(default_factory=dict)  # of the basket, that Claude gives each

    def __post_init__(self) -> None:
        self.by = {r.symbol: r for r in self.rows}
        self.moves = {s: returns(c.closes) for s, c in self.found.items() if c.closes}
        self.usual = usual(list(self.found.values()), COMPARED)
        self.how = strategy.words(self.strategy)

    def sector(self, s: str) -> str:
        return self.by[s].sector if s in self.by else ""

    def market(self, s: str) -> Currency:
        home = currencies()[self.basket["currency"]]
        if s in self.own:
            return place(home, self.own[s])[0]
        return markets()[self.found[s].figures["currency"]]

    def against(self) -> dict[str, str]:
        """What may not be picked, and why."""
        out = {s: f"Claude gives it no place: {x['why']}" for s, x in self.shares.items() if x["share"] <= 0}
        out |= {s: f"Claude: {o['summary']}" for s, o in self.answers.items() if o["verdict"] == "skip"}
        return out | {s: f"Not for this basket: {why}" for s, why in self.foreign.items()}

    def told(self, s: str) -> dict[str, Any]:
        """What Claude hears of a stock from code. Never a quantity, cost, growth or amount."""
        r = self.by.get(s)
        if not r:
            return {"symbol": s, "name": self.names[s], "figures": "unknown"}
        c = self.found[s]

        def short(x: Any) -> Any:
            return float(f"{x:.4g}") if isinstance(x, float) else x

        return {
            "symbol": s,
            "name": r.name,
            "sector": r.sector,
            "industry": c.figures.get("industry"),
            "currency": c.figures.get("currency"),
            "price": r.price,
            "score": short(r.score),
            "scores": {k: short(x) for k, x in r.scores.items()},
            "figures": {k: short(c.figures.get(k)) for k in FIGURES},
            "median_of_its_sector": {k: short(x) for k, x in self.usual.get(r.sector, {}).items()},
            "price_path_percent": {k: short(r.measures[k]) for k in PATH},
            "price_levels": {k: short(x) for k, x in price_levels(c).items()},
        }

    def before(self, s: str) -> dict[str, Any]:
        """What was set at the last check, in the stock's own currency, and which of it was reached."""
        c = self.cases.get(s)
        if not c:
            return {}
        rate, price = self.rate(s), self.by[s].price if s in self.by else None
        now = None if price is None else price * rate
        out: dict[str, Any] = {
            k: None if (x := getattr(c, k)) is None else round(x / rate, 4) for k in PRICES
        }
        out |= {"day": str(c.day), "review": str(c.review or "none"), "wrong_if": c.wrong_if, "set_by": c.by}
        return {**out, "reached": [text for _, text in reached(c, now, self.today)]}

    def rate(self, s: str) -> float:
        return self.rates[self.market(s).code]

    def case(self, s: str) -> Case:
        """What this scan makes of a stock, with what stays of the case before."""
        said, r = self.answers.get(s), self.by.get(s)
        code, rate = self.market(s).code, self.rate(s)
        size = self.shares.get(s)
        base = Case(
            day=self.today,
            sector=self.sector(s),
            score=r.score if r else None,
            scores=dict(r.scores) if r else {},
            currency=code,
            rate=rate,
            share=size["share"] if size else None,
            share_why=size["why"] if size else "",
        )
        if not said:
            return follow(replace(base, error=self.errors.get(s, "not checked")), self.cases.get(s))
        prices, wrong = checked(said, r.price if r else None, self.today)
        prices |= {k: x * rate for k in PRICES if (x := prices[k]) is not None}
        for x in wrong:
            log.warning("%s: left out of Claude's answer: %s", s, x)
        new = replace(
            base,
            verdict=said["verdict"],
            summary=said["summary"],
            price_view=said.get("price_view", ""),
            news=tuple(said["news"]),
            for_it=tuple(said.get("for_it", ())),
            against_it=tuple(said.get("against_it", ())),
            sources=tuple(said["sources"]),
            buy_at=prices["buy_at"],
            sell_below=prices["sell_below"],
            sell_above=prices["sell_above"],
            review=prices["review"],
            wrong_if=said["wrong_if"],
            levels_why=said["levels_why"],
            left_out=tuple(wrong),
        )
        return follow(new, self.cases.get(s))


Step = Callable[[str], None]


class Finder:
    def __init__(self, store: Store) -> None:
        self.store = store
        self.jobs: dict[int, dict[str, Any]] = {}  # by basket: how far its scan is, or why it failed
        self._lock = threading.Lock()  # guards `jobs`
        self._one_at_a_time = threading.Lock()  # Yahoo refuses who asks too much

    def start(self, basket_id: int) -> None:
        """A scan of the markets, for the whole basket."""
        basket = self.store.basket(basket_id)
        assert basket
        r = rules_of(self.store, basket_id)
        check(basket, r)
        self._begin(basket, lambda step: self.scan(basket, r, step))

    def start_analysis(self, basket_id: int) -> None:
        """What is held and followed, without a scan."""
        basket = self.store.basket(basket_id)
        assert basket
        if not self.market(basket, {}, []).own:
            raise Refused("Nothing is held or followed yet. Find stocks first")
        self._begin(basket, lambda step: self.analyze(basket, rules_of(self.store, basket_id), step))

    def start_check(self, basket_id: int, symbol: str) -> None:
        """Only the check of one stock of the basket, with today's news and price."""
        basket = self.store.basket(basket_id)
        assert basket
        if symbol not in self.store.assets(basket_id):
            raise Refused(f"{symbol} is not in this basket")
        self._begin(basket, lambda step: self.check_one(basket, symbol, step))

    def _begin(self, basket: dict[str, Any], what: Callable[[Step], None]) -> None:
        i = basket["id"]
        with self._lock:
            if self.jobs.get(i, {}).get("running"):
                raise Refused("Claude is working on this basket already")
            self.jobs[i] = {"running": True, "step": "Waiting for another scan", "error": ""}
        threading.Thread(target=self.run, args=(basket, what), daemon=True).start()

    def run(self, basket: dict[str, Any], what: Callable[[Step], None]) -> None:
        def step(text: str) -> None:
            self.jobs[basket["id"]] = {"running": True, "step": text, "error": ""}
            if not text.startswith(("Read ", "Claude checked")):  # progress, not a step
                log.info("%s: %s", basket["name"], text)

        error = ""
        try:
            what(step)
        except Exception as e:
            log.exception("Claude's work on basket %s", basket["id"])
            error = str(e) or repr(e)
        self.jobs[basket["id"]] = {"running": False, "step": "", "error": error}

    def scan(self, basket: dict[str, Any], r: Rules, step: Step) -> None:
        with self._one_at_a_time:
            rates = self.rates(basket)
            if r.from_bio:
                r = self.from_bio(basket, r, rates, list(self.held(basket).values()), step)
            market = self.read(basket, r, rates, step)
        if basket["bio"]:
            self.take_out(market, step)
        fits = Basket({s: market.sector(s) for s in market.held}, r.stocks)
        size = min(LONG, max(SHORT, math.ceil(SPARE * fits.places)))
        chosen = {x.symbol for x in shortlist(market.rows, fits, market.moves, size, market.against())}
        could_buy = [x for x in market.rows if x.symbol in chosen or x.own]
        self.check_all(market, [*sorted(market.held), *(x.symbol for x in could_buy)], step)
        compared, failed = self.give_shares(market, r, could_buy, step)

        self.read_cases_again(market)
        cases = {s: market.case(s) for s in [*market.held, *(x.symbol for x in could_buy)]}
        gone = {s for s in market.held if cases[s].verdict == "broken" and cases[s].proven()}
        fits = Basket({s: market.sector(s) for s in market.held - gone}, r.stocks)
        could_buy.sort(key=lambda x: (-(cases[x.symbol].share or 0), -(x.score or 0), x.symbol))
        picks = [x.symbol for x in pick(could_buy, fits, market.moves, market.against())]
        self.keep(market, cases, picks, step)
        saved = {**market.about, "comparison": compared, "comparison_error": failed}
        saved["checked"] = len(market.answers)
        saved["volatility"] = self.volatility(market, r)
        saved["stocks"] = [self.shown(market, x) for x in market.rows]
        self.store.save_scan(basket["id"], saved)
        for s, why in market.foreign.items():
            log.info("%s: %s left out, not for this basket: %s", basket["name"], s, why)
        for s, o in market.answers.items():
            log.info("%s: Claude on %s, %s: %s", basket["name"], s, o["verdict"], o["summary"])
        log.info("%s: scan finished, %s new stocks picked", basket["name"], len(picks))

    def read_cases_again(self, market: Market) -> None:
        """The user may have set prices since they were read: theirs are never replaced."""
        now = self.store.cases(market.basket["id"])
        market.cases = {s: now[name] for s, name in market.own.items() if name in now}

    def keep(self, market: Market, cases: dict[str, Case], picks: list[str], step: Step) -> None:
        """Saves the case of what is in the basket and of the picks, which are followed from now on. What an earlier scan put there and this one
        didn't pick goes out again."""
        i, home = market.basket["id"], currencies()[market.basket["currency"]]
        # the basket may have changed while the scan ran
        known, bought = self.store.assets(i), {e.symbol for e in self.store.events(i) if e.symbol}
        for s in picks:
            if s in market.own:
                continue
            own = own_symbol(home, m := market.market(s), s.removesuffix(m.suffix))
            market.own[s] = own
            if own not in known:
                self.store.add_asset(
                    i, Asset(own, market.by[s].name, script=stock_script(home, "yahoo", own)), market.today
                )
                cases[s] = replace(cases[s], found=True)
        for s, own in list(market.own.items()):
            old = market.cases.get(s)
            if (
                old
                and old.found
                and old.by != "you"
                and s not in picks
                and own in known
                and own not in bought
            ):
                self.store.delete_asset(i, own)
                del market.own[s]
        there = self.store.assets(i)
        self.store.save_cases(
            i, {own: cases[s] for s, own in market.own.items() if s in cases and own in there}
        )
        step("Fetching the prices of what is followed")
        prices.refresh(self.store, i)

    def volatility(self, market: Market, r: Rules) -> dict[str, float | None]:
        """Of the basket, in % a year: as it is, and after all that is to do now."""
        lines = today.now(self.store, market.basket, r.model_dump())["lines"]
        of = {own: s for s, own in market.own.items()}
        out = {}
        for k in ("now", "after"):
            shares = {of.get(x["symbol"], ""): x[f"share_{k}"] for x in lines}
            known = None not in shares.values()
            out[k] = (
                plan.basket_volatility({s: x / 100 for s, x in shares.items()}, market.moves)
                if known
                else None
            )
        return out

    @staticmethod
    def index_moves(basket: dict[str, Any]) -> list[dict[str, Any]]:
        """How much each index of the basket moves, in % a year."""
        try:
            closes = yahoo.index_closes([i["symbol"] for i in basket["indexes"]])
        except Exception as e:  # only for a figure beside the others
            log.warning("no prices of the indexes: %r", e)
            closes = {}
        return [
            {"name": i["name"], "volatility": volatility(list(returns(closes.get(i["symbol"], {})).values()))}
            for i in basket["indexes"]
        ]

    @staticmethod
    def shown(market: Market, r: Row) -> dict[str, Any]:
        """A stock of the scan, as it is saved."""
        size = market.shares.get(r.symbol)
        return {
            **asdict(r),
            "currency": market.found[r.symbol].figures["currency"],
            "industry": market.found[r.symbol].figures.get("industry") or "",
            "own": market.own.get(r.symbol, ""),
            "opinion": market.answers.get(r.symbol),
            "opinion_error": market.errors.get(r.symbol, ""),
            "share": size["share"] if size else None,
            "share_why": size["why"] if size else "",
        }

    def analyze(self, basket: dict[str, Any], r: Rules, step: Step) -> None:
        """Checks and compares what is held and followed. It adds no stock and takes none out."""
        i, home = basket["id"], currencies()[basket["currency"]]
        mine, kinds = self.market(basket, {}, []), self.store.assets(i)
        of = {s: mine.market(s) for s in mine.own}
        wanted = [s for s, name in mine.own.items() if kinds[name].kind.lower() == "stock"]
        with self._one_at_a_time:
            step(f"Reading {len(wanted)} companies")
            rates = self.rates(basket, sorted({c.code for c in of.values()} | {home.code}))
            read: list[Candidate] = []
            for c in {of[s].code: of[s] for s in wanted}.values():
                read += yahoo.candidates(c, [s for s in wanted if of[s] is c], lambda _: None)
        if len([x for x in read if x.closes]) * 2 < len(wanted):
            raise RuntimeError(
                f"Yahoo gave data for only {len(read)} of {len(wanted)} companies. Try again later"
            )
        market = self.against_last(basket, rates, read)
        followed = [x for x in market.rows if x.own]
        self.check_all(market, [*sorted(market.held), *(x.symbol for x in followed)], step)
        compared, failed = self.give_shares(market, r, followed, step)
        # the user may have set prices or taken a stock out while it ran
        there = self.store.assets(i)
        self.read_cases_again(market)
        looked = [*market.held, *(x.symbol for x in followed)]
        self.store.save_cases(i, {market.own[s]: market.case(s) for s in looked if market.own[s] in there})
        if not compared:  # what was said of the whole before stays
            raise RuntimeError(f"The stocks were checked, but not compared. {failed}")
        last = self.last_scan(i)
        self.store.save_analysis(
            i,
            {
                "at": datetime.now(UTC).isoformat(timespec="seconds"),
                "comparison": compared,
                "comparison_error": "",
                "volatility": self.volatility(market, r),
                "indexes": self.index_moves(basket),
                "scored_against": last["at"] if last else None,
            },
        )
        for s, o in market.answers.items():
            log.info("%s: Claude on %s, %s: %s", basket["name"], s, o["verdict"], o["summary"])
        log.info("%s: analysis finished", basket["name"])

    def on_the_whole(self, basket_id: int) -> dict[str, Any] | None:
        """What Claude last said of the whole basket, in a scan or an analysis, whichever is newer."""
        scan, found = self.last_scan(basket_id), self.store.last_analysis(basket_id)
        if scan and (not found or found["at"] < scan["at"]):
            found = {k: scan[k] for k in ("at", "comparison", "comparison_error", "volatility", "indexes")}
            found["scored_against"] = scan["at"]
        if not found:
            return None
        return {**found, "old": datetime.now(UTC) - datetime.fromisoformat(found["at"]) > STALE}

    def check_one(self, basket: dict[str, Any], symbol: str, step: Step) -> None:
        home = currencies()[basket["currency"]]
        s, c = yahoo_symbol(home, symbol), place(home, symbol)[0]
        with self._one_at_a_time:
            step(f"Reading {symbol}")
            rates = self.rates(basket, [c.code])
            found = yahoo.candidates(c, [s], lambda _: None)
        market = self.against_last(basket, rates, found, only=symbol)
        self.check_all(market, [s], step)
        if s in market.errors:
            raise RuntimeError(market.errors[s])
        self.read_cases_again(market)
        self.store.save_cases(basket["id"], {symbol: market.case(s)})

    def company(self, basket: dict[str, Any], symbol: str) -> dict[str, Any]:
        """What a company does and its figures as Yahoo has them now, beside the medians of its sector in the last scan."""
        home = currencies()[basket["currency"]]
        s, c = yahoo_symbol(home, symbol), place(home, symbol)[0]
        found = yahoo.candidates(c, [s], lambda _: None)
        if not found:
            raise RuntimeError(f"Yahoo gave no figures for {symbol}")
        f = found[0].figures
        scan = self.last_scan(basket["id"])
        same = [x["measures"] for x in (scan or {"stocks": []})["stocks"] if x["sector"] == f.get("sector")]
        return {
            "at": datetime.now(UTC).isoformat(timespec="seconds"),
            **{k: f.get(k) or "" for k in ("sector", "industry", "business")},
            "currency": f["currency"],
            "results_expected": f.get("results_expected"),
            "loss": (f.get("earnings_per_share") or 0) < 0,
            "figures": {**measures(found[0]), **{k: f.get(k) for k in FIGURES if k != "results_expected"}},
            "medians": sector_medians(same) if f.get("sector") else {},
            "medians_at": scan["at"] if scan else None,
        }

    def last_scan(self, basket_id: int) -> dict[str, Any] | None:
        x = self.store.last_scan(basket_id)
        return x if x and x.get("format") == FORMAT else None

    @staticmethod
    def rates(basket: dict[str, Any], codes: Sequence[str] = ()) -> dict[str, float]:
        """Of every market that the basket buys in."""
        return {m: yahoo.rate(m, basket["currency"]) for m in codes or basket["markets"]}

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
        self, basket: dict[str, Any], r: Rules, rates: dict[str, float], held: list[str], step: Step
    ) -> Rules:
        """Claude's filters for the bio, the strategy and what is held, tried on the markets until enough companies pass, and saved."""
        how = strategy.words(self.store.strategy(basket["id"]))
        made_for = mark(basket["bio"], how, basket["markets"], held)
        if r.made_for == made_for:
            return r
        places = [markets()[m] for m in basket["markets"]]
        about = {k: text for k, (_, text) in yahoo.FIELDS.items()}
        step("Claude reads the bio, the strategy and what you hold")
        best: tuple[int, Rules] | None = None
        tried: list[tuple[dict[str, Any], str]] = []
        for _ in range(TRIES):
            where = "; ".join(c.market for c in places)
            asked = rules.prompt(
                basket["bio"], how, held, where, basket["currency"], about, yahoo.industries(), tried
            )
            answer = rules.QUESTION.put(self.ask, asked)
            angles, wrong, passed = [], [], set[str]()
            for x in rules.usable(answer):
                angle = Angle(**x)
                try:
                    for c in places:
                        passed |= set(yahoo.screen(c, *angle.asked_of_yahoo(rates[c.code]))[1])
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

    def take_out(self, market: Market, step: Step) -> None:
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
        held = [f"{market.names[s]} ({s})" for s in sorted(market.held)]

        def one(some: list[dict[str, Any]]) -> None:
            try:
                answer = belongs.QUESTION.put(self.ask, belongs.prompt(market.basket["bio"], held, some))
                asked = {x["symbol"] for x in some}
                market.foreign |= {s: why for s, why in belongs.left_out(answer).items() if s in asked}
            except Exception as e:
                log.warning("%s companies were not compared with the bio: %s", len(some), e)
                market.about["bio_error"] = str(e)

        with ThreadPoolExecutor(AT_ONCE) as pool:
            list(pool.map(one, [told[i : i + TOGETHER] for i in range(0, len(told), TOGETHER)]))

    def market(
        self,
        basket: dict[str, Any],
        rates: dict[str, float],
        found: list[Candidate],
        about: dict[str, Any] | None = None,
        only: str = "",
        peers: Sequence[Row] = (),
    ) -> Market:
        """What was read, scored, beside what the basket has: all of it, or `only` one stock."""
        i, home = basket["id"], currencies()[basket["currency"]]
        events, known, cases = self.store.events(i), self.store.assets(i), self.store.cases(i)
        rows, _ = overview.assets(events, self.store.prices(i), home.today())
        held = {yahoo_symbol(home, x["symbol"]) for x in rows if only in ("", x["symbol"])}
        ever = {e.symbol for e in events if e.kind == "buy"}
        # what was sold comes back only through a search
        own = {yahoo_symbol(home, s): s for s in known if only in ("", s)}
        own = {s: name for s, name in own.items() if only or s in held or name not in ever}
        how = self.store.strategy(i)
        weights = {k: how[k] for k in strategy.COUNTS}
        return Market(
            about=about or {},
            basket=basket,
            strategy=how,
            own=own,
            names={s: known[name].name or name for s, name in own.items()},
            held=held,
            notes={
                s: [e.note for e in events if e.kind == "buy" and e.symbol == own[s] and e.note] for s in held
            },
            cases={s: cases[name] for s, name in own.items() if name in cases},
            rates=rates,
            found={x.symbol: x for x in found},
            rows=score(found, held, own.keys() - held, weights, peers),
            today=home.today(),
        )

    def against_last(
        self, basket: dict[str, Any], rates: dict[str, float], found: list[Candidate], only: str = ""
    ) -> Market:
        """What was read, scored against the companies of the last scan: the basket's own are too few to rank. Without a scan the scores are unknown."""
        mine = {x.symbol for x in found}
        peers = [
            Row(x["symbol"], x["name"], x["sector"], x["price"], x["measures"])
            for x in (self.last_scan(basket["id"]) or {"stocks": []})["stocks"]
            if x["scores"] and x["symbol"] not in mine
        ]
        market = self.market(basket, rates, found, only=only, peers=peers)
        if not peers:
            for r in market.rows:
                r.scores, r.score = dict.fromkeys(r.scores), None
        return market

    def read(self, basket: dict[str, Any], r: Rules, rates: dict[str, float], step: Step) -> Market:
        home = currencies()[basket["currency"]]
        mine = self.market(basket, rates, [])
        places = [markets()[m] for m in basket["markets"]]
        places.sort(key=lambda c: (c is not home, c.code != "USD"))
        taken = {plain(name) for name in mine.names.values()} - {""}
        angles: dict[str, set[str]] = {}
        about_angles, lists = [], []
        of: dict[str, Currency] = {}  # the market of each stock
        for a in r.angles:
            passed = 0
            for c in places:
                step(f"Screening {c.market}")
                total, found = yahoo.screen(c, *a.asked_of_yahoo(rates[c.code]))
                passed += total
                of |= {s: c for s in found if s not in of}
                angles.setdefault(a.name, set()).update(found)
                lists.append(list(found.items()))
            about_angles.append({**a.model_dump(), "passed": passed})
        # a company listed in several markets is read once: in the home one first, then in the US
        company: dict[str, str] = {}
        for s, name in sorted((x for some in lists for x in some), key=lambda x: places.index(of[x[0]])):
            company.setdefault(plain(name) or s, s)
        single = set(company.values())
        screened = share_out(
            [[s for s, name in some if s in single and plain(name) not in taken] for some in lists],
            yahoo.MOST,
        )
        if not screened and not mine.own:
            raise Refused("No stock passes these filters. Loosen one")
        # the basket's own are scored too, whether or not they pass; only stocks can be known to Yahoo
        kinds = self.store.assets(basket["id"])
        extra = [s for s, name in mine.own.items() if kinds[name].kind.lower() == "stock"]
        of |= {s: mine.market(s) for s in extra}
        rates |= {
            c.code: yahoo.rate(c.code, home.code) for c in map(mine.market, mine.own) if c.code not in rates
        }
        wanted = list(dict.fromkeys([*screened, *extra]))
        step(f"Reading {len(wanted)} companies")
        read: list[Candidate] = []
        for c in {of[s].code: of[s] for s in wanted}.values():
            some, before = [s for s in wanted if of[s] is c], len(read)
            read += yahoo.candidates(
                c,
                some,
                lambda n, before=before: step(f"Read {before + n} of {len(wanted)} companies"),  # type: ignore[misc]
            )
        # a refusal must not look like a poor market
        if len([x for x in read if x.closes and x.symbol in screened]) * 2 < len(screened):
            raise RuntimeError(
                f"Yahoo gave data for only {len(read)} of {len(wanted)} companies. Try again later"
            )
        about = {
            "format": FORMAT,
            "at": datetime.now(UTC).isoformat(timespec="seconds"),
            "day": str(home.today()),
            "rules": r.model_dump(),
            "strategy": mine.strategy,
            "angles": about_angles,
            "read": len(read),
            "bio_error": "",
            "not_compared": [name for s, name in mine.own.items() if s not in {x.symbol for x in read}],
            "indexes": self.index_moves(basket),
        }
        market = self.market(basket, rates, read, about)
        for x in market.rows:
            x.angles = [name for name, symbols in angles.items() if x.symbol in symbols]
        return market

    def check_all(self, market: Market, todo: list[str], step: Step) -> None:
        """Each stock once, on the web: does something speak against buying it, or does the reason for holding it still stand? And at which prices to act."""
        ready, count = 0, threading.Lock()
        bio, day = market.basket["bio"], str(market.today)
        step(f"Claude checks {len(todo)} stocks: {', '.join(todo)}")

        def one(s: str) -> None:
            nonlocal ready
            told, where = market.told(s), market.market(s).market  # these search the web: never amounts
            try:
                if s in market.held:
                    asked = holding.prompt(
                        told, market.notes[s], market.before(s), bio, market.how, where, day
                    )
                    market.answers[s] = holding.QUESTION.put(self.ask, asked)
                else:
                    asked = opinion.prompt(told, bio, market.how, where, day)
                    market.answers[s] = opinion.QUESTION.put(self.ask, asked)
            except Exception as e:
                log.warning("no answer on %s: %s", s, e)
                market.errors[s] = str(e)
            with count:
                ready += 1
                step(f"Claude checked {ready} of {len(todo)} stocks")

        with ThreadPoolExecutor(AT_ONCE) as pool:
            list(pool.map(one, todo))
        # Claude is out of reach or over its limit: nothing was learnt, so nothing may be saved
        if todo and not market.answers:
            raise RuntimeError(f"No stock could be checked, so nothing was changed. {market.errors[todo[0]]}")

    def give_shares(
        self, market: Market, r: Rules, could_buy: list[Row], step: Step
    ) -> tuple[dict[str, Any] | None, str]:
        """The comparison, with its shares put into `market`; or why there is none."""
        step("Claude compares them and says how much of the basket each deserves")
        try:
            compared = self.compare(market, r, could_buy)
        except Exception as e:
            log.warning("%s: no comparison: %s", market.basket["name"], e)
            return None, str(e)
        market.shares = {x["symbol"]: x for x in compared["shares"]}
        return compared, ""

    def compare(self, market: Market, r: Rules, could_buy: list[Row]) -> dict[str, Any]:
        new = [x.symbol for x in could_buy if x.symbol not in market.against()]
        both = [*sorted(market.held), *new]
        if not both:
            raise RuntimeError("There is no stock to compare")
        told = []
        for s in both:
            answer = market.answers.get(s)
            told.append(
                {
                    **market.told(s),
                    "held": s in market.held,
                    "found_by": market.by[s].angles if s in market.by else [],
                    "check": {k: v for k, v in answer.items() if k not in ("sources", "version")}
                    if answer
                    else "not checked",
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
        limits = {
            "stocks": r.stocks,
            "most_in_one_stock_percent": r.max_share,
            "most_in_one_sector_percent": r.max_sector,
            "cash_to_keep_percent": r.min_cash,
        }
        asked = comparison.prompt(market.basket["bio"], market.how, limits, told, pairs)
        answer = comparison.QUESTION.put(self.ask, asked)
        return comparison.usable(answer, market.held, set(new))


# in a company's name, and different from one market's list to the other's
FORMS = set(
    "plc inc incorporated corp corporation co company ltd limited se ag sa nv spa adr the public".split()
)


def plain(name: str) -> str:
    """A company's name without its legal form: Apple Inc. and Apple are one company, and N.V. is NV."""
    text = re.sub(r"\bclass \w\b", " ", name.lower().replace(".", ""))
    words = re.sub(r"[^\w ]", " ", text).split()
    return " ".join(w for w in words if w not in FORMS) or " ".join(words)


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
