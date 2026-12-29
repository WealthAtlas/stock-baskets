"""What to do now with each stock of a basket: worked out again at every look, from today's prices, what is held, and the case of each stock (`case.py`).
Claude's part is in the case: how much a stock deserves and at which prices. Code turns it into shares and amounts, and keeps the user's limits.

Only a check that says "broken", with a source, says sell. A price that is reached says look: the news decides, and there are days for it.
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date

from baskets.business.case import Case, reached
from baskets.business.ranking import YEAR, Moves, volatility

SMALL = 0.02  # of the basket: a smaller trade costs more than it mends
TINY = 1e-9
ORDER = ("sell", "trim", "look", "more", "buy", "wait", "hold", "skip")
TO_DO = ORDER[:5]


@dataclass(frozen=True)
class Bounds:
    """The user's. In % of the basket, except the first and the last."""

    stocks: int
    max_share: float
    max_sector: float
    min_cash: float
    part_shares: bool = False  # the broker sells parts of a share


@dataclass(frozen=True)
class Stock:
    """In the basket: held, or followed with a quantity of 0. The price is in the basket's currency."""

    symbol: str
    name: str = ""
    quantity: float = 0
    value: float | None = None
    growth: float | None = None
    price: float | None = None
    old: bool = False  # the price is from too long ago to act on
    since: date | None = None  # held since
    case: Case | None = None

    @property
    def sector(self) -> str:
        return self.case.sector if self.case else ""

    @property
    def now(self) -> float | None:
        """A price to act on."""
        return None if self.old else self.price


@dataclass
class Line:
    symbol: str
    name: str
    sector: str
    held: bool
    verdict: str  # see ORDER
    reason: str
    price: float | None
    growth: float | None = None
    days: int | None = None  # held for
    share_now: float | None = None  # %
    share_after: float | None = None
    quantity: float | None = None  # to buy or sell
    amount: float | None = None
    to_sell_price: float | None = None  # how far the price is from it, %
    at_risk: float | None = None  # money lost from here if it is sold at its sell price
    # what asks for the user, in words that stay the same while it lasts, each with its text: for the alerts (alerts.py)
    causes: list[tuple[str, str]] = field(default_factory=list)
    price_known: bool = False  # there is a price to act on


@dataclass
class Plan:
    lines: list[Line]
    at_risk: float | None = None  # % of the basket, over all with a sell price
    no_sell_price: list[str] = field(default_factory=list)  # held, so the figure above leaves them out


def broken(s: Stock) -> bool:
    """Claude found that the reason for holding it is gone, and shows where."""
    return bool(s.case and s.case.verdict == "broken" and s.case.proven())


def _doubts(s: Stock, today: date) -> list[tuple[str, str]]:
    """Why the user should look at a held stock, each with its cause. No cause: nothing happened, so it is no alert."""
    c = s.case
    if s.price is None:
        return [("", "It has no price")]
    out = [("no_prices", "Its price is old")] if s.old else []
    if c is None:
        return [*out, ("", "Not checked yet")]
    out += reached(c, s.now, today)
    if c.verdict == "broken":
        out.append(("unproven", "Claude says the reason for it is gone, without a source"))
    elif c.verdict == "unclear":
        # a doubt from the daily news is told, also when there was one before
        out.append((f"news {c.heard}" if c.heard else "unclear", f"Claude is unsure: {c.summary}"))
    elif c.error:
        out.append(("", f"The last check failed ({c.error})"))
    elif not c.verdict:
        out.append(("", "Not checked yet"))
    elif c.verdict in ("wait", "skip"):  # said before it was bought
        out.append(("against", f"Claude spoke against buying it: {c.summary}"))
    if c.share == 0:
        out.append(("no_place", f"Claude gives it no place in the basket: {c.share_why}"))
    return out


def _not_now(s: Stock, today: date) -> tuple[str, str, str] | None:
    """What to do instead of buying a followed stock, the cause if it asks for the user, and why; or None."""
    c = s.case
    if c is None or (not c.verdict and not c.error):
        return "wait", "", "Not checked yet"
    if c.verdict in ("skip", "broken"):
        return "skip", "", c.summary
    if c.share == 0:
        return "skip", "", f"Claude gives it no place in the basket: {c.share_why}"
    if c.error:
        return "wait", "", f"The last check failed ({c.error})"
    if c.review is not None and c.review <= today:
        return "look", "review", "Its review day has come"
    if s.now is None:
        return "wait", "", "It has no price" if s.price is None else "Its price is old"
    if c.verdict in ("wait", "unclear"):
        if c.buy_at is not None and s.now <= c.buy_at:
            return "look", "buy_at", f"It is at the price to buy at, and Claude said wait: {c.summary}"
        return "wait", "", c.summary
    if c.sell_below is not None and s.now <= c.sell_below:
        return "wait", "", "It fell under its sell price before it was bought"
    if c.buy_at is not None and s.now > c.buy_at:
        return "wait", "", "Over the price to buy at"
    if c.share is None:
        return "wait", "", "It has no share of the basket yet"
    return None


def decide(stocks: Sequence[Stock], cash: float, value: float | None, bounds: Bounds, today: date) -> Plan:
    """Without a known value of the basket there are verdicts and no amounts."""
    whole = value or 0.0
    held = [s for s in stocks if s.quantity > 0]
    kept = [s for s in held if not broken(s)]
    trades: dict[str, tuple[float, float]] = {}  # symbol -> quantity and amount, below 0 for a sale
    cut = _cuts(kept, whole, bounds) if whole else {}
    for s in held if whole else ():
        price = s.price or 0
        if broken(s):
            trades[s.symbol] = -s.quantity, -s.quantity * price
        elif s.symbol in cut and (quantity := _part(s.quantity, cut[s.symbol] / price)):
            trades[s.symbol] = -quantity, -quantity * price
    why_not = {s.symbol: no for s in stocks if s.quantity <= 0 and (no := _not_now(s, today))}
    wanted = [s for s in stocks if s.quantity <= 0 and s.symbol not in why_not]
    bought, refused = _buys(kept, wanted, trades, cash, whole, bounds, today) if whole else ({}, {})
    trades |= bought
    if not whole:
        text = "The value of the basket is unknown" if value is None else "The basket has no money yet"
        refused = {s.symbol: text for s in wanted}
    why_not |= {symbol: ("wait", "", text) for symbol, text in refused.items()}

    lines = [
        _held(s, cut, trades, bounds, whole, today) if s.quantity > 0 else _followed(s, why_not)
        for s in stocks
    ]
    worth = {s.symbol: s.value or 0 for s in stocks}
    cash_after = cash - sum(amount for _, amount in trades.values())
    after = {x: 0.0 if broken(s) else worth[x] + trades.get(x, (0, 0))[1] for s in stocks for x in [s.symbol]}
    whole_after = sum(after.values()) + cash_after
    for x in lines:
        if x.symbol in trades:
            x.quantity, x.amount = map(abs, trades[x.symbol])
        if whole:
            x.share_now, x.share_after = (
                worth[x.symbol] / whole * 100,
                after[x.symbol] / whole_after * 100 if whole_after > 0 else None,
            )
    lines.sort(key=lambda x: (ORDER.index(x.verdict), -(x.amount or x.share_now or 0), x.symbol))
    risks = [x.at_risk for x in lines if x.held and x.at_risk is not None]
    without = [x.symbol for x in lines if x.held and x.at_risk is None]
    known = whole and (risks or not held)
    return Plan(lines, sum(risks) / whole * 100 if known else None, without)


def _part(held: float, wanted: float) -> float:
    """How many shares to sell to get rid of `wanted` and never of all: whole ones, unless part shares are held. 0 when that can't be."""
    if held != int(held):
        return min(round(wanted, 6), held)
    return float(min(math.ceil(wanted - TINY), held - 1))


def _cuts(kept: Sequence[Stock], whole: float, bounds: Bounds) -> dict[str, float]:
    """The money to take out of what is over a limit of the user. What is only over Claude's share runs on: cutting winners costs fees."""
    most, most_sector = whole * bounds.max_share / 100, whole * bounds.max_sector / 100
    priced = [s for s in kept if s.value and s.price]
    cut = {s.symbol: (s.value or 0) - most for s in priced if (s.value or 0) > most}
    for sector in {s.sector for s in priced if s.sector}:
        inside = sorted((s for s in priced if s.sector == sector), key=_rank, reverse=True)
        over = sum((s.value or 0) - cut.get(s.symbol, 0) for s in inside) - most_sector
        # the least wanted first, down to the share that Claude gives it; only when that is not enough, below it
        for floor in (True, False):
            for s in inside:
                keep = whole * ((s.case and s.case.share) or 0) / 100 if floor else 0
                more = min(over, (s.value or 0) - cut.get(s.symbol, 0) - keep)
                if more > 0:
                    cut[s.symbol] = cut.get(s.symbol, 0) + more
                    over -= more
    return {s: x for s, x in cut.items() if x >= SMALL * whole}


def _rank(s: Stock) -> tuple[float, float, str]:
    """The most wanted first: by the share that Claude gives it, then by score."""
    c = s.case
    return -((c and c.share) or 0), -((c and c.score) or 0), s.symbol


def _buys(
    kept: Sequence[Stock],
    wanted: Sequence[Stock],
    sold: Mapping[str, tuple[float, float]],
    cash: float,
    whole: float,
    bounds: Bounds,
    today: date,
) -> tuple[dict[str, tuple[float, float]], dict[str, str]]:
    """Up to the share that each deserves, with the cash over what is to be kept, sales included. And why a new one gets nothing."""
    left = cash - sum(amount for _, amount in sold.values()) - whole * bounds.min_cash / 100
    has = {s.symbol: (s.value or 0) + sold.get(s.symbol, (0, 0))[1] for s in kept}
    in_sector: dict[str, float] = {}
    for s in kept:
        in_sector[s.sector] = in_sector.get(s.sector, 0) + has[s.symbol]
    places = bounds.stocks - len(kept)
    more = [s for s in kept if s.symbol not in sold and not _doubts(s, today) and s.case and s.case.share]
    more = [s for s in more if s.case and (s.case.buy_at is None or (s.price or 0) <= s.case.buy_at)]
    out, why = dict[str, tuple[float, float]](), dict[str, str]()
    for s in sorted([*more, *wanted], key=_rank):
        assert s.case and s.case.share and s.price
        new = s.quantity <= 0
        if new and places <= 0:
            why[s.symbol] = "The basket has all its stocks"
            continue
        want = whole * min(s.case.share, bounds.max_share) / 100 - has.get(s.symbol, 0)
        room = whole * bounds.max_sector / 100 - in_sector.get(s.sector, 0) if s.sector else math.inf
        allowed = min(want, room, left)
        quantity = allowed / s.price + TINY
        quantity = math.floor(quantity * 1e4) / 1e4 if bounds.part_shares else float(math.floor(quantity))
        amount = quantity * s.price
        if quantity > 0 and amount >= SMALL * whole:
            out[s.symbol] = quantity, amount
            left -= amount
            in_sector[s.sector] = in_sector.get(s.sector, 0) + amount
            places -= new
        elif new and room < min(want, left):
            why[s.symbol] = f"{s.sector} has the most that one sector may have"
        elif new and left < want:
            why[s.symbol] = "Too little cash for it now"
        elif new:
            why[s.symbol] = "Its share of the basket buys no whole share"
    return out, why


def _held(
    s: Stock,
    cut: Mapping[str, float],
    trades: Mapping[str, tuple[float, float]],
    bounds: Bounds,
    whole: float,
    today: date,
) -> Line:
    c, doubts = s.case, _doubts(s, today)
    first: list[tuple[str, str]] = []
    if broken(s):
        verdict, reason = "sell", c.summary if c else ""
        first, doubts = [("sell", reason)], []
    elif s.symbol in cut:
        if (s.value or 0) > whole * bounds.max_share / 100:
            over = f"Over the most in one stock, {bounds.max_share:g}%"
        else:
            over = f"{s.sector} is over the most in one sector, {bounds.max_sector:g}%"
        verdict = "trim" if s.symbol in trades else "look"
        over += "" if s.symbol in trades else ", and one share is all there is to sell"
        first = [("trim", over)]
        reason = ". ".join(text for _, text in [*first, *doubts])
    elif doubts:
        verdict, reason = "look", ". ".join(text for _, text in doubts)
    elif s.symbol in trades:
        verdict, reason = "more", (c and c.share_why) or "It has less than the share it deserves"
        first = [("more", reason)]
    else:
        verdict, reason = "hold", c.summary if c else ""
    line = Line(s.symbol, s.name, s.sector, True, verdict, reason, s.price, s.growth)
    line.causes = [x for x in [*first, *doubts] if x[0]]
    line.price_known = s.now is not None
    line.days = (today - s.since).days if s.since else None
    if c and c.sell_below is not None and s.now:
        line.to_sell_price = (c.sell_below / s.now - 1) * 100
        line.at_risk = max(0.0, s.quantity * (s.now - c.sell_below))
    return line


def _followed(s: Stock, why_not: Mapping[str, tuple[str, str, str]]) -> Line:
    c = s.case
    verdict, cause, reason = why_not.get(s.symbol, ("buy", "buy", (c.share_why or c.summary) if c else ""))
    line = Line(s.symbol, s.name, s.sector, False, verdict, reason, s.price)
    line.causes = [(cause, reason)] if cause else []
    line.price_known = s.now is not None
    return line


def basket_volatility(shares: Mapping[str, float], moves: Moves) -> float | None:
    """In % a year, of these shares (1 is all) over the last year: cash doesn't move. None when it is unknown for one of them."""
    shares = {s: x for s, x in shares.items() if x > 0}
    if not shares:
        return 0.0
    if any(s not in moves for s in shares):
        return None
    days = sorted(set.intersection(*(set(moves[s]) for s in shares)))[-YEAR:]
    return volatility([sum(x * moves[s][d] for s, x in shares.items()) for d in days])
