"""What to sell, trim, buy and hold: a verdict for each stock of a basket and each pick, with whole shares and amounts, and how stable the basket
is before and after. No network, no Claude: its checks are passed in, and only one that says "broken" with a source can lead to a sale.
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from baskets.business.ranking import YEAR, Basket, Moves, Row, pick, volatility

SMALL = 0.02  # of the basket: a smaller trade costs more than it mends
WEAK, STRONG = 30, 50  # a score under the first needs a look; from the second on, more may be bought
MUCH_BETTER = 25  # points of score
TINY = 1e-9


@dataclass(frozen=True)
class Bounds:
    """The user's. In % of the basket, except the first."""

    stocks: int
    max_share: float
    max_sector: float
    min_cash: float


@dataclass(frozen=True)
class Holding:
    symbol: str
    name: str
    sector: str  # "" is unknown, and then in no limit of a sector
    quantity: float
    value: float | None
    growth: float | None  # %
    price: float | None = None  # the scan's
    volatility: float | None = None
    score: float | None = None
    problem: str = ""  # why it can't be judged
    results: str = ""  # due too soon to buy more
    check: Mapping[str, Any] | None = None  # Claude's: `advisor/holding.py`
    check_error: str = ""


@dataclass
class Line:
    symbol: str
    name: str
    sector: str
    verdict: str  # sell, trim, look, more, buy, hold
    reason: str
    score: float | None
    price: float | None
    growth: float | None = None
    share_now: float | None = None  # %
    share_after: float | None = None
    quantity: float | None = None  # to buy or sell
    amount: float | None = None


@dataclass(frozen=True)
class Stability:
    """In %. None is unknown."""

    volatility: float | None = None
    stock: str = ""  # the largest, and its share
    stock_share: float | None = None
    sector: str = ""
    sector_share: float | None = None
    invested: float | None = None
    cash: float | None = None


@dataclass(frozen=True)
class Plan:
    lines: list[Line]
    now: Stability
    after: Stability


ORDER = ("sell", "trim", "look", "more", "buy", "hold")


def split_money(
    volatility: Mapping[str, float],
    sectors: Mapping[str, str],
    money: float,
    most: float,
    room: Mapping[str, float],
) -> dict[str, float]:
    """Less for a stock that moves more, so that each brings about the same risk. All grow together until one reaches `most`, or a sector its
    `room`; the rest goes to the others, and what finds no place stays over."""
    weight = {s: 1 / v for s, v in volatility.items()}
    out = dict.fromkeys(weight, 0.0)
    left, sector_left = max(0.0, money), {k: max(0.0, x) for k, x in room.items()}
    open_ = {s for s in weight if sector_left.get(sectors[s], 1) > 0}
    while open_ and left > TINY:
        by_sector: dict[str, float] = {}
        for s in open_:
            by_sector[sectors[s]] = by_sector.get(sectors[s], 0) + weight[s]
        total = sum(weight[s] for s in open_)
        step = min(
            left / total,
            *((most - out[s]) / weight[s] for s in open_),
            *(sector_left[k] / w for k, w in by_sector.items() if k in sector_left),
        )
        for s in open_:
            out[s] += step * weight[s]
        for k, w in by_sector.items():
            if k in sector_left:
                sector_left[k] -= step * w
        left -= step * total
        allowed = TINY * max(1.0, money)
        open_ = {
            s for s in open_ if most - out[s] > allowed and sector_left.get(sectors[s], math.inf) > allowed
        }
    return out


def broken(h: Holding) -> bool:
    """Claude found that the reason for holding it is gone, and shows where."""
    return bool(h.check and h.check["verdict"] == "broken" and _sources(h.check))


def _sources(check: Mapping[str, Any]) -> list[str]:
    return [x for x in check.get("sources", []) if x.startswith(("https://", "http://"))]


def _doubts(h: Holding) -> list[str]:
    """Why the user should look at it."""
    out = []
    if h.problem:
        out.append(h.problem)
    elif h.score is None:
        out.append("Not scored")
    if h.score is not None and h.score < WEAK:
        out.append(f"Weak score: {h.score:.0f}")
    if h.volatility is None and not h.problem:
        out.append("How much it moves is unknown")
    if h.check is None:
        out.append(f"Claude did not check it{f' ({h.check_error})' if h.check_error else ''}")
    elif h.check["verdict"] == "unclear":
        out.append("Claude is unsure whether the reason for it stands")
    elif h.check["verdict"] == "broken":
        out.append("Claude says the reason for it is gone, without a source")
    return out


def propose(
    holdings: Sequence[Holding],
    rows: Sequence[Row],
    moves: Moves,
    against: Mapping[str, str],
    cash: float,
    value: float | None,
    bounds: Bounds,
) -> Plan:
    """`rows`: what may be picked, in the order of their score; they get `picked` and `why_not`. Without a known value of the basket there are
    verdicts and picks, and no amounts."""
    kept = [h for h in holdings if not broken(h)]
    basket = Basket({h.symbol: h.sector for h in kept}, bounds.stocks)
    whole = value or 0.0
    picks, goal = _affordable(kept, rows, basket, moves, against, whole, bounds)

    cut = _cuts(kept, goal, whole, bounds) if whole else {}
    trades: dict[str, tuple[float, float]] = {}  # symbol -> quantity and amount, below 0 for a sale
    for h in holdings if whole else ():
        price = h.price or (h.value or 0) / h.quantity
        if broken(h):
            trades[h.symbol] = -h.quantity, -h.quantity * price
        elif h.symbol in cut:
            quantity = _part(h.quantity, cut[h.symbol] / price)
            if quantity:
                trades[h.symbol] = -quantity, -quantity * price
    trades |= _buys(kept, picks, goal, trades, cash, whole, bounds) if whole else {}

    lines = [_line(h, cut, trades, rows, against, bounds, whole) for h in holdings]
    for r in picks:
        why = f"Fills a free place{f' in {r.sector}' if r.sector else ''}"
        if r.symbol not in trades:
            why += ". No amount: " + (
                "the value of the basket is unknown" if value is None else "too little cash for it now"
            )
        lines.append(Line(r.symbol, r.name, r.sector, "buy", why, r.score, r.price))

    worth = {h.symbol: h.value for h in holdings}
    after = {x.symbol: (worth.get(x.symbol) or 0) + trades.get(x.symbol, (0, 0))[1] for x in lines}
    for s in (h.symbol for h in holdings if broken(h)):
        after[s] = 0.0
    cash_after = cash - sum(amount for _, amount in trades.values())
    whole_after = sum(after.values()) + cash_after
    for x in lines:
        if x.symbol in trades:
            x.quantity, x.amount = map(abs, trades[x.symbol])
        if whole:
            x.share_now = (worth.get(x.symbol) or 0) / whole * 100
            x.share_after = after[x.symbol] / whole_after * 100
    lines.sort(key=lambda x: (ORDER.index(x.verdict), -(x.score or 0), x.symbol))
    if not whole:
        return Plan(lines, Stability(), Stability())
    sectors = {x.symbol: x.sector for x in lines}
    return Plan(
        lines,
        stability({s: x or 0 for s, x in worth.items()}, sectors, cash, moves),
        stability(after, sectors, cash_after, moves),
    )


def _part(held: float, wanted: float) -> float:
    """How many shares to sell to get rid of `wanted` and never of all: whole ones, unless part shares are held. 0 when that can't be."""
    if held != int(held):
        return min(round(wanted, 6), held)
    return float(min(math.ceil(wanted - TINY), held - 1))


def _affordable(
    kept: Sequence[Holding],
    rows: Sequence[Row],
    basket: Basket,
    moves: Moves,
    against: Mapping[str, str],
    whole: float,
    bounds: Bounds,
) -> tuple[list[Row], dict[str, float]]:
    """The picks and what each stock should be worth. A pick of which one share is over its target gives its place to the next; when that is
    so for all, they stay, without amounts."""
    dear: dict[str, str] = {}
    while True:
        picks = pick(rows, basket, moves, {**against, **dear})
        goal = _targets(kept, picks, whole, bounds)
        over = [r for r in picks if r.price and goal[r.symbol] < r.price]
        if not whole or (picks and not over) or not (picks or dear):
            return picks, goal
        if not picks:
            picks = pick(rows, basket, moves, against)
            return picks, _targets(kept, picks, whole, bounds)
        dear[over[-1].symbol] = "Its part of the money buys no share"  # one at a time


def _targets(kept: Sequence[Holding], picks: Sequence[Row], whole: float, bounds: Bounds) -> dict[str, float]:
    most, most_sector = whole * bounds.max_share / 100, whole * bounds.max_sector / 100
    fixed = {h.symbol: min(h.value or 0, most) for h in kept if not h.volatility}
    moves_by = {h.symbol: h.volatility for h in kept if h.volatility}
    moves_by |= {r.symbol: r.measures["volatility"] or 70 for r in picks}
    everything: list[Holding | Row] = [*kept, *picks]
    sectors = {x.symbol: x.sector for x in everything}
    room = {k: most_sector for k in sectors.values() if k}
    for s, x in fixed.items():
        if sectors[s]:
            room[sectors[s]] -= x
    money = whole * (1 - bounds.min_cash / 100) - sum(fixed.values())
    return fixed | split_money(moves_by, sectors, money, most, room)


def _cuts(
    kept: Sequence[Holding], goal: Mapping[str, float], whole: float, bounds: Bounds
) -> dict[str, float]:
    """The money to take out of what is over a limit. What is only over its target runs on."""
    most, most_sector = whole * bounds.max_share / 100, whole * bounds.max_sector / 100
    cut = {h.symbol: h.value - goal[h.symbol] for h in kept if h.value and h.value > most}
    for sector in {h.sector for h in kept if h.sector}:
        inside = [h for h in kept if h.sector == sector]
        over = sum((h.value or 0) - cut.get(h.symbol, 0) for h in inside) - most_sector
        for h in sorted(inside, key=lambda h: h.score or 0):
            has = (h.value or 0) - cut.get(h.symbol, 0)
            more = min(over, has - goal[h.symbol])
            if more > 0 and over - more < SMALL * whole:  # the rest is too small for a trade of its own
                more = min(over, has)
            if more > 0:
                cut[h.symbol] = cut.get(h.symbol, 0) + more
                over -= more
    return {s: x for s, x in cut.items() if x >= SMALL * whole}


def _buys(
    kept: Sequence[Holding],
    picks: Sequence[Row],
    goal: Mapping[str, float],
    sold: Mapping[str, tuple[float, float]],
    cash: float,
    whole: float,
    bounds: Bounds,
) -> dict[str, tuple[float, float]]:
    """The best score first, up to its target, with the cash over what is to be kept."""
    left = cash - sum(amount for _, amount in sold.values()) - whole * bounds.min_cash / 100
    has = {h.symbol: (h.value or 0) + sold.get(h.symbol, (0, 0))[1] for h in kept}
    in_sector: dict[str, float] = {}
    for h in kept:
        in_sector[h.sector] = in_sector.get(h.sector, 0) + has[h.symbol]
    good = [
        h
        for h in kept
        if h.symbol not in sold and not h.results and not _doubts(h) and (h.score or 0) >= STRONG
    ]
    buyable: list[Holding | Row] = [*good, *picks]
    out = {}
    for x in sorted(buyable, key=lambda x: (-(x.score or 0), x.symbol)):
        want = min(goal[x.symbol] - has.get(x.symbol, 0), left)
        if x.sector:
            want = min(want, whole * bounds.max_sector / 100 - in_sector.get(x.sector, 0))
        if not x.price or want <= 0:
            continue
        quantity = math.floor(want / x.price + TINY)
        amount = quantity * x.price
        if quantity and amount >= SMALL * whole:
            out[x.symbol] = float(quantity), amount
            left -= amount
            in_sector[x.sector] = in_sector.get(x.sector, 0) + amount
    return out


def _line(
    h: Holding,
    cut: Mapping[str, float],
    trades: Mapping[str, tuple[float, float]],
    rows: Sequence[Row],
    against: Mapping[str, str],
    bounds: Bounds,
    whole: float,
) -> Line:
    doubts, said = _doubts(h), h.check["summary"] if h.check else ""
    if broken(h):
        verdict, reason = "sell", said
    elif h.symbol in cut:
        if (h.value or 0) > whole * bounds.max_share / 100:
            over = f"Over the most in one stock, {bounds.max_share:g}%"
        else:
            over = f"{h.sector} is over the most in one sector, {bounds.max_sector:g}%"
        if h.symbol in trades:
            verdict, reason = "trim", ". ".join([over, *doubts])
        else:
            verdict, reason = "look", ". ".join([f"{over}, and one share is all there is to sell", *doubts])
    elif doubts:
        verdict, reason = "look", ". ".join(doubts)
        free = [r for r in rows if not (r.picked or r.problem or r.results or r.symbol in against)]
        best = max(free, key=lambda r: r.score or 0, default=None)
        if best and h.score is not None and (best.score or 0) >= h.score + MUCH_BETTER:
            reason += f". {best.name or best.symbol} was not picked and scores {best.score:.0f}"
    elif h.symbol in trades:
        verdict, reason = "more", "Under its target, and nothing speaks against it"
    else:
        verdict, reason = "hold", ". ".join(x for x in (said, h.results) if x)
    return Line(h.symbol, h.name, h.sector, verdict, reason, h.score, h.price, h.growth)


def stability(worth: Mapping[str, float], sectors: Mapping[str, str], cash: float, moves: Moves) -> Stability:
    whole = sum(worth.values()) + cash
    if whole <= 0:
        return Stability()
    shares = {s: x / whole for s, x in worth.items() if x > 0}
    by_sector: dict[str, float] = {}
    for s, x in shares.items():
        name = sectors.get(s) or "Unknown sector"
        by_sector[name] = by_sector.get(name, 0) + x
    stock = max(shares, key=lambda s: shares[s], default="")
    sector = max(by_sector, key=lambda s: by_sector[s], default="")
    return Stability(
        _volatility(shares, moves),
        stock,
        shares.get(stock, 0) * 100,
        sector,
        by_sector.get(sector, 0) * 100,
        sum(shares.values()) * 100,
        cash / whole * 100,
    )


def _volatility(shares: Mapping[str, float], moves: Moves) -> float | None:
    """Of the basket as it is now, over the last year: cash doesn't move."""
    if not shares:
        return 0.0
    if any(s not in moves for s in shares):
        return None
    days = sorted(set.intersection(*(set(moves[s]) for s in shares)))[-YEAR:]
    return volatility([sum(x * moves[s][d] for s, x in shares.items()) for d in days])
