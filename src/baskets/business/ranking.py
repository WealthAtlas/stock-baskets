"""Scores stocks for one basket: from the figures and prices of all candidates to scores, a shortlist for Claude to check, and picks.
Amounts and what to do now are in `plan.py`.

Reject what can't be judged or sold again, score the rest on four things, each as important as the basket's strategy says, and take the best that fit.
The score is an ordering, not a forecast: it has not been tested on past data.
"""

import math
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from statistics import fmean, median, stdev
from typing import Any

YEAR, MONTH = 252, 21  # days of trading
MAX_CORRELATION = 0.8  # moves almost as one with something that is in the basket
PEERS = 8  # a sector with fewer known values is compared with all candidates
COMMON_DAYS = 120  # fewer than this say nothing of how two stocks move together

# What each score is made of: a measure, and whether more is better.
SCORES: dict[str, dict[str, bool]] = {
    "value": {"earnings_yield": True, "book_yield": True, "cash_yield": True, "ebitda_yield": True},
    "quality": {"roe": True, "operating_margin": True, "debt_to_equity": False},
    "growth": {"sales_growth_quarter": True, "profit_growth_quarter": True},
    "trend": {"return_12m": True, "return_6m": True, "above_200d": True},
}
WITH_ALL = ("trend",)  # compared with all candidates; the others with their own sector


@dataclass(frozen=True)
class Candidate:
    symbol: str
    figures: Mapping[str, Any]  # from `yahoo.read`; None is unknown
    closes: Mapping[date, float]  # adjusted for splits and dividends: only for returns
    turnover: float | None  # money traded on a usual day
    min_turnover: float = 0  # with less than this in its market it is too hard to sell again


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
    own: bool = False  # in the basket, not bought yet
    angles: list[str] = field(default_factory=list)  # the searches that found it
    problem: str = ""  # why it can't be judged or bought, whatever the others are
    picked: bool = False
    why_not: str = ""
    correlation: float | None = None  # the highest with anything in the basket or picked before it
    correlated_with: str = ""


def returns(closes: Mapping[date, float]) -> dict[date, float]:
    days = sorted(closes)
    return {b: closes[b] / closes[a] - 1 for a, b in zip(days, days[1:], strict=False)}


def volatility(moves: Sequence[float]) -> float | None:
    """Of daily returns in the last year, in % a year."""
    last = moves[-YEAR:]
    return stdev(last) * math.sqrt(YEAR) * 100 if len(last) >= COMMON_DAYS else None


def measures(c: Candidate) -> dict[str, float | None]:
    f = c.figures
    days = sorted(c.closes)
    prices = [c.closes[d] for d in days]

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
        "above_50d": (prices[-1] / fmean(prices[-50:]) - 1) * 100 if len(prices) >= 50 else None,
        "change_1m": change(MONTH, 0),
        "change_3m": change(3 * MONTH, 0),
        "change_6m": change(YEAR // 2, 0),
        "change_12m": change(YEAR, 0),
        "under_52w_high": (prices[-1] / max(prices[-YEAR:]) - 1) * 100 if len(prices) >= YEAR else None,
        "volatility": volatility(moves := list(returns(c.closes).values())),
        "usual_daily_move": stdev(moves[-3 * MONTH :]) * 100 if len(moves) >= 3 * MONTH else None,
        "turnover": c.turnover,
    }


def price_levels(c: Candidate) -> dict[str, float]:
    """Where the price has been, in the stock's own currency: what Claude sets its prices by."""
    price, closes = c.figures.get("price"), [c.closes[d] for d in sorted(c.closes)]
    if price is None or not closes:
        return {}
    scale = price / closes[-1]  # the closes are without dividends, and London's in pence
    out = {}
    for name, days in (("50d", 50), ("200d", 200)):
        if len(closes) >= days:
            out[f"average_{name}"] = fmean(closes[-days:]) * scale
    for name, days in (("3m", 3 * MONTH), ("52w", YEAR)):
        if len(closes) >= days:
            out |= {f"low_{name}": min(closes[-days:]) * scale, f"high_{name}": max(closes[-days:]) * scale}
    return out


def usual(candidates: Sequence[Candidate], figures: Sequence[str]) -> dict[str, dict[str, float]]:
    """The median of each figure in each sector, where enough are known: is a P/E of 18 dear here?"""
    known: dict[str, dict[str, list[float]]] = {}
    for c in candidates:
        for f in figures:
            if (x := c.figures.get(f)) is not None and (sector := c.figures.get("sector")):
                known.setdefault(sector, {}).setdefault(f, []).append(x)
    return {s: {f: median(xs) for f, xs in by.items() if len(xs) >= PEERS} for s, by in known.items()}


# the multiples, which `measures` keeps upside down
MULTIPLES = {"pe": "earnings_yield", "pb": "book_yield", "ev_to_ebitda": "ebitda_yield"}


def sector_medians(among: Sequence[Mapping[str, float | None]]) -> dict[str, float]:
    """The median of each measure among the companies of one sector, where enough are known. A multiple is of those that have one: a loss has no P/E."""
    out = {}
    for name in {k for m in among for k in m}:
        known = [x for m in among if (x := m.get(name)) is not None]
        if len(known) >= PEERS:
            out[name] = median(known)
    for name, upside_down in MULTIPLES.items():
        known = [100 / x for m in among if (x := m.get(upside_down))]
        if len(known) >= PEERS:
            out[name] = median(known)
    return out


def percentile(x: float, among: Sequence[float]) -> float:
    """0 is the lowest and 100 the highest of `among`, which has `x` in it. Equal ones share the middle."""
    if len(among) < 2:
        return 50.0
    below, equal = sum(y < x for y in among), sum(y == x for y in among)
    return 100 * (below + (equal - 1) / 2) / (len(among) - 1)


def give_scores(rows: Sequence[Row], weights: Mapping[str, float]) -> None:
    """A score is known when at least half of its measures are; the whole one when all that count are."""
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
        count = {name: w for name, w in weights.items() if w > 0}
        known = {name: x for name in count if (x := r.scores[name]) is not None}
        whole = bool(count) and len(known) == len(count)
        r.score = sum(known[k] * w for k, w in count.items()) / sum(count.values()) if whole else None


def unfit(c: Candidate, m: Mapping[str, float | None]) -> str:
    """Why a stock can't be judged or sold again, or "". How much it may move is Claude's to judge."""
    if c.figures.get("price") is None:
        return "No price"
    if m["return_12m"] is None or m["volatility"] is None:
        return "Less than a year of prices"
    if m["turnover"] is None or m["turnover"] < c.min_turnover:
        return "Too little traded"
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


@dataclass(frozen=True)
class Basket:
    """What the picks must fit."""

    held: Mapping[str, str]  # what is held, by the screener's symbol: its sector, "" if unknown
    stocks: int  # how many the user wants to hold

    @property
    def places(self) -> int:
        return max(0, self.stocks - len(self.held))

    @property
    def per_sector(self) -> int:
        return max(1, math.ceil(self.stocks / 3))


Moves = Mapping[str, Mapping[date, float]]  # symbol -> day -> the return of that day


def score(
    candidates: Sequence[Candidate],
    held: Collection[str],
    own: Collection[str],
    weights: Mapping[str, float] | None = None,
    peers: Sequence[Row] = (),
) -> list[Row]:
    """Every candidate, the best first and those without a score last. `own`: in the basket, not bought yet. `weights`: how much each
    of SCORES counts; without them all count the same. `peers`: only compared with, and not in the answer."""
    weights = weights or dict.fromkeys(SCORES, 1)
    rows = []
    for c in candidates:
        m, f = measures(c), c.figures
        row = Row(c.symbol, f.get("name") or "", f.get("sector") or "", f.get("price"), m)
        row.held, row.own = c.symbol in held, c.symbol in own
        row.problem = unfit(c, m)
        rows.append(row)
    # what can't be bought would only distort the comparison; the basket's own stocks are compared, whatever is wrong with them
    scored = [r for r in rows if r.held or r.own or not r.problem]
    give_scores([*scored, *peers], weights)
    for r in scored:
        if r.score is None and not r.problem:
            missing = [name for name in SCORES if weights.get(name) and r.scores[name] is None]
            r.problem = f"Too few figures for {', '.join(missing)}"
    for r in rows:
        r.why_not = "Held" if r.held else r.problem
    return sorted(rows, key=lambda r: (r.score is None, -(r.score or 0), r.symbol))


def in_turns(rows: Sequence[Row]) -> list[Row]:
    """New stocks that could be bought: the best of each angle, then the second best of each, and so on."""
    fit = [r for r in rows if not r.why_not and not r.own]
    lists = [[r for r in fit if a in r.angles] for a in dict.fromkeys(a for r in fit for a in r.angles)]
    out: dict[str, Row] = {}
    for i in range(max(map(len, lists), default=0)):
        for some in lists:
            if i < len(some):
                out.setdefault(some[i].symbol, some[i])
    return list(out.values())


def shortlist(
    rows: Sequence[Row], basket: Basket, moves: Moves, size: int, against: Mapping[str, str]
) -> list[Row]:
    """The new stocks that Claude checks: more than there are places, because it may take some out."""
    full = {s for s in basket.held.values() if list(basket.held.values()).count(s) >= basket.per_sector}
    fit = []
    for r in in_turns(rows):
        if r.symbol in against:
            r.why_not = against[r.symbol]
        elif r.sector and r.sector in full:
            r.why_not = f"Already {basket.per_sector} in {r.sector}"
        else:
            fit.append(r)
    spare = max(0, size - basket.places)
    chosen = _take(fit, basket, moves, size, max(1, math.ceil((basket.stocks + spare) / 3)))
    for r in fit:
        r.why_not = r.why_not or ("" if r in chosen else "Not on the shortlist: others came first")
    return chosen


def pick(rows: Sequence[Row], basket: Basket, moves: Moves, against: Mapping[str, str]) -> list[Row]:
    """The first of `rows` for the free places. How much one sector may have is a limit of the plan."""
    fit = []
    for r in rows:
        r.picked = False
        r.why_not = r.problem or against.get(r.symbol, "")
        if not r.why_not:
            fit.append(r)
    chosen = _take(fit, basket, moves, basket.places, basket.stocks + len(basket.held))
    for r in fit:
        r.picked = r in chosen
        if not r.picked and not r.why_not:
            r.why_not = "Others came first" if basket.places else "The basket has all its stocks"
    return chosen


def _take(fit: Sequence[Row], basket: Basket, moves: Moves, most: int, per_sector: int) -> list[Row]:
    """Down the list, leaving out what would make the basket one-sided, and saying so."""
    near = {s: moves[s] for s in basket.held if s in moves}
    sectors, out = list(basket.held.values()), list[Row]()
    for r in fit:
        if len(out) >= most:
            break
        found = [(x, s) for s, m in near.items() if (x := correlation(moves[r.symbol], m)) is not None]
        r.correlation, r.correlated_with = max(found, default=(None, ""))
        if r.sector and sectors.count(r.sector) >= per_sector:
            r.why_not = f"Already {per_sector} in {r.sector}"
        elif r.correlation is not None and r.correlation > MAX_CORRELATION:
            r.why_not = f"Moves with {r.correlated_with}"
        else:
            out.append(r)
            near[r.symbol] = moves[r.symbol]
            sectors.append(r.sector)
    return out
