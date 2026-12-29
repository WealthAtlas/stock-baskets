"""Picks stocks for one basket: from the figures and prices of all candidates to scores, picks and amounts. The same data always gives the
same picks. What Claude finds afterwards can only take a stock out (`against`): then the next best takes its place.

Reject what can't be judged or held, score the rest on four things, then go down the list and take the best that fit the basket.
The score is an ordering, not a forecast: it has not been tested on past data (docs/plan.md, phase 4).
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from statistics import fmean, stdev
from typing import Any

YEAR, MONTH = 252, 21  # days of trading
MAX_CORRELATION = 0.8  # moves almost as one with something that is in the basket
PEERS = 8  # a sector with fewer known values is compared with all candidates
COMMON_DAYS = 120  # fewer than this say nothing of how two stocks move together

# What each score is made of: a measure, and whether more is better. Equal weights: nothing yet says that one matters more.
SCORES: dict[str, dict[str, bool]] = {
    "value": {"earnings_yield": True, "book_yield": True, "cash_yield": True, "ebitda_yield": True},
    "quality": {"roe": True, "operating_margin": True, "debt_to_equity": False},
    "growth": {"sales_growth_quarter": True, "profit_growth_quarter": True},
    "trend": {"return_12m": True, "return_6m": True, "above_200d": True},
}
WITH_ALL = ("trend",)  # compared with all candidates; the others with their own sector


@dataclass(frozen=True)
class Limits:
    """Beyond these a stock is not even scored."""

    min_turnover: float  # money traded on a usual day
    max_volatility: float = 70  # % a year
    results_days: int = 5  # no buying this shortly before results


@dataclass(frozen=True)
class Candidate:
    symbol: str
    figures: Mapping[str, Any]  # from `yahoo.read`; None is unknown
    closes: Mapping[date, float]  # adjusted for splits and dividends: only for returns
    turnover: float | None  # money traded on a usual day


@dataclass
class Row:
    """One candidate, and what became of it."""

    symbol: str
    name: str
    sector: str
    price: float | None
    measures: dict[str, float | None]
    scores: dict[str, float | None] = field(default_factory=dict)  # 0 to 100: better than this % of its peers
    score: float | None = None
    held: bool = False
    picked: bool = False
    why_not: str = ""
    correlation: float | None = None  # the highest with anything in the basket or picked before it
    correlated_with: str = ""
    share: float | None = None  # % of the money to invest now
    quantity: int | None = None
    amount: float | None = None


def returns(closes: Mapping[date, float]) -> dict[date, float]:
    days = sorted(closes)
    return {b: closes[b] / closes[a] - 1 for a, b in zip(days, days[1:], strict=False)}


def measures(c: Candidate) -> dict[str, float | None]:
    f = c.figures
    days = sorted(c.closes)
    prices = [c.closes[d] for d in days]
    moves = list(returns(c.closes).values())[-YEAR:]

    def change(start: int, end: int) -> float | None:
        """In %, between two moments, in days of trading before the last."""
        return (prices[-1 - end] / prices[-1 - start] - 1) * 100 if len(prices) > start else None

    def upside_down(name: str) -> float | None:
        """A multiple as a yield in %, so that cheap is high. Below 0 is a loss, and the worst: 0."""
        x = f.get(name)
        return None if x is None else 100 / x if x > 0 else 0.0

    average = fmean(prices[-200:]) if len(prices) >= 200 else None
    loss = f.get("pe") is None and (f.get("earnings_per_share") or 0) < 0
    return {
        "earnings_yield": 0.0 if loss else upside_down("pe"),
        "book_yield": upside_down("pb"),
        "ebitda_yield": upside_down("ev_to_ebitda"),
        "cash_yield": f.get("cash_yield"),
        "roe": f.get("roe"),
        "operating_margin": f.get("operating_margin"),
        "debt_to_equity": f.get("debt_to_equity"),
        "sales_growth_quarter": f.get("sales_growth_quarter"),
        "profit_growth_quarter": f.get("profit_growth_quarter"),
        # the last month is left out: what rose most in it often falls back
        "return_12m": change(YEAR, MONTH),
        "return_6m": change(YEAR // 2, MONTH),
        "above_200d": (prices[-1] / average - 1) * 100 if average else None,
        "volatility": stdev(moves) * math.sqrt(YEAR) * 100 if len(moves) >= COMMON_DAYS else None,
        "turnover": c.turnover,
    }


def percentile(x: float, among: Sequence[float]) -> float:
    """0 is the lowest and 100 the highest of `among`, which has `x` in it. Equal ones share the middle."""
    if len(among) < 2:
        return 50.0
    below, equal = sum(y < x for y in among), sum(y == x for y in among)
    return 100 * (below + (equal - 1) / 2) / (len(among) - 1)


def give_scores(rows: Sequence[Row]) -> None:
    """A score is known when at least half of its measures are; the whole one when all four are."""
    for name, parts in SCORES.items():
        got: dict[str, list[float]] = {r.symbol: [] for r in rows}
        for measure, more_is_better in parts.items():
            known = {r.symbol: x for r in rows if (x := r.measures[measure]) is not None}
            everyone = list(known.values())
            sectors: dict[str, list[float]] = {}
            for r in rows:
                if r.symbol in known:
                    sectors.setdefault(r.sector, []).append(known[r.symbol])
            for r in rows:
                if r.symbol not in known:
                    continue
                peers = sectors[r.sector]
                if name in WITH_ALL or len(peers) < PEERS or not r.sector:
                    peers = everyone
                p = percentile(known[r.symbol], peers)
                got[r.symbol].append(p if more_is_better else 100 - p)
        for r in rows:
            mine = got[r.symbol]
            r.scores[name] = fmean(mine) if len(mine) * 2 >= len(parts) else None
    for r in rows:
        four = [x for x in r.scores.values() if x is not None]
        r.score = fmean(four) if len(four) == len(SCORES) else None


def unfit(c: Candidate, m: Mapping[str, float | None], limits: Limits, today: date) -> str:
    """Why a stock is not even scored, or ""."""
    if c.figures.get("price") is None:
        return "No price"
    if m["return_12m"] is None or m["volatility"] is None:
        return "Less than a year of prices"
    if m["turnover"] is None or m["turnover"] < limits.min_turnover:
        return "Too little traded"
    if m["volatility"] > limits.max_volatility:
        return f"Moves too much: {m['volatility']:.0f}% a year"
    results = c.figures.get("results_expected")
    if results and today <= date.fromisoformat(results) <= today + timedelta(days=limits.results_days):
        return f"Results expected on {date.fromisoformat(results):%-d %b}"
    return ""


def correlation(a: Mapping[date, float], b: Mapping[date, float]) -> float | None:
    """Of the daily returns in the last year. None when they have too few days in common."""
    days = sorted(a.keys() & b.keys())[-YEAR:]
    if len(days) < COMMON_DAYS:
        return None
    x, y = [a[d] for d in days], [b[d] for d in days]
    mx, my = fmean(x), fmean(y)
    spread = math.sqrt(sum((i - mx) ** 2 for i in x) * sum((j - my) ** 2 for j in y))
    return sum((i - mx) * (j - my) for i, j in zip(x, y, strict=True)) / spread if spread else None


def split_money(volatility: Mapping[str, float], cash: float, most: float) -> dict[str, float]:
    """Less for a stock that moves more, so that each brings about the same risk. None gets over `most`: the rest goes to the others."""
    out: dict[str, float] = {}
    open_, left = dict(volatility), cash
    while open_:
        total = sum(1 / v for v in open_.values())
        parts = {s: left / v / total for s, v in open_.items()}
        over = [s for s, x in parts.items() if x > most]
        if not over:
            return out | parts
        for s in over:
            out[s] = most
            left -= most
            del open_[s]
    return out


@dataclass(frozen=True)
class Basket:
    """What the picks must fit."""

    held: Mapping[str, str]  # what is held, by the screener's symbol: its sector, "" if unknown
    cash: float
    value: float | None
    stocks: int  # how many the user wants to hold
    max_share: float  # % of the basket in one stock


def rank(
    candidates: Sequence[Candidate],
    basket: Basket,
    held_closes: Mapping[str, Mapping[date, float]],
    limits: Limits,
    today: date,
    against: Mapping[str, str] | None = None,
) -> list[Row]:
    """Every candidate, the best first and those without a score last. `against`: stocks that may not be picked, and why. They are
    still scored, so that the others keep theirs."""
    by_symbol = {c.symbol: c for c in candidates}
    rows = []
    for c in candidates:
        m, f = measures(c), c.figures
        row = Row(c.symbol, f.get("name") or "", f.get("sector") or "", f.get("price"), m)
        row.held = c.symbol in basket.held
        row.why_not = unfit(c, m, limits, today)
        rows.append(row)
    # what can't be bought would only distort the comparison; what is held is compared, whatever is wrong with it
    scored = [r for r in rows if not r.why_not or r.held]
    give_scores(scored)
    for r in scored:
        if r.score is None and not r.why_not:
            missing = [name for name in SCORES if r.scores[name] is None]
            r.why_not = f"Too few figures for {', '.join(missing)}"
        if r.held:
            r.why_not = "Held"
        elif not r.why_not:
            r.why_not = (against or {}).get(r.symbol, "")
    rows.sort(key=lambda r: (r.score is None, -(r.score or 0), r.symbol))

    moves = {s: returns(closes) for s, closes in held_closes.items() if s in basket.held}
    _pick(rows, basket, {s: returns(c.closes) for s, c in by_symbol.items()}, moves)
    return rows


def _pick(
    rows: list[Row],
    basket: Basket,
    moves: Mapping[str, Mapping[date, float]],
    held: Mapping[str, Mapping[date, float]],
) -> None:
    """Again without each stock of which not even one share fits in its amount, until all picks can be bought."""
    too_dear: set[str] = set()
    fit = [r for r in rows if not r.why_not]
    while True:
        places = max(0, basket.stocks - len(basket.held))
        per_sector = max(1, math.ceil(basket.stocks / 3))
        near, sectors = dict(held), list(basket.held.values())
        picks: list[Row] = []
        for r in fit:
            r.picked, r.share, r.quantity, r.amount = False, None, None, None
            if r.symbol in too_dear:
                continue
            found = [(x, s) for s, m in near.items() if (x := correlation(moves[r.symbol], m)) is not None]
            r.correlation, r.correlated_with = max(found, default=(None, ""))
            if len(picks) >= places:
                r.why_not = "Others scored better" if places else "The basket has all its stocks"
            elif sectors.count(r.sector) >= per_sector and r.sector:
                r.why_not = f"Already {per_sector} in {r.sector}"
            elif r.correlation is not None and r.correlation > MAX_CORRELATION:
                r.why_not = f"Moves with {r.correlated_with}"
            else:
                r.why_not, r.picked = "", True
                picks.append(r)
                near[r.symbol] = moves[r.symbol]
                sectors.append(r.sector)
        if not picks and too_dear:  # the cash buys no share of anything: say what to buy, without amounts
            for r in fit:
                r.why_not = ""
            return _pick(rows, replace(basket, cash=0), moves, held)
        if not picks or basket.cash <= 0:
            return
        most = (basket.value or basket.cash) * basket.max_share / 100
        parts = split_money({r.symbol: r.measures["volatility"] or 70 for r in picks}, basket.cash, most)
        dear = [r for r in picks if r.price and parts[r.symbol] < r.price]
        if dear:
            r = dear[-1]  # one at a time, the lowest score first: without it the others get more
            too_dear.add(r.symbol)
            r.picked, r.why_not = False, "One share costs more than its part of the cash"
            continue
        for r in picks:
            assert r.price
            r.quantity = int(parts[r.symbol] / r.price)
            r.amount = r.quantity * r.price
            r.share = r.amount / basket.cash * 100
        return
