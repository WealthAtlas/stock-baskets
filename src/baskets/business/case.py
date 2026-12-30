"""The case for one stock: what Claude found, how much of the basket it deserves, and the prices and the day at which to act or look again.
Claude or the user sets them; code checks that they make sense, keeps them right after a split, and says when one is reached. No network, no Claude."""

from collections.abc import Mapping
from dataclasses import asdict, dataclass, field, fields, replace
from datetime import date
from typing import Any

from baskets.business.changes import Refused

PRICES = ("buy_at", "sell_below", "sell_above")
BY_USER, BY_CLAUDE = "you", "Claude"


@dataclass(frozen=True)
class Case:
    """Prices are in the basket's currency. None: there is none, or it is unknown."""

    day: date  # of the check, or of the user's change
    verdict: str = ""  # fits, wait, skip of a stock to buy; stands, unclear, broken of one that is held; "" is not checked
    summary: str = ""
    price_view: str = ""  # of a stock to buy: is it dear, hyped, fair or cheap, and why
    news: tuple[str, ...] = ()
    for_it: tuple[str, ...] = ()
    against_it: tuple[str, ...] = ()
    sources: tuple[str, ...] = ()
    error: str = ""  # why there is no answer
    share: float | None = None  # % of the basket it should get; 0 is no place
    share_why: str = ""
    buy_at: float | None = None  # buy at this price or lower; None: at today's
    sell_below: float | None = None
    sell_above: float | None = None
    review: date | None = None
    wrong_if: str = ""
    levels_why: str = ""
    by: str = BY_CLAUDE  # who set the prices, the day and the share
    left_out: tuple[str, ...] = ()  # what Claude set and code refused
    lowered_from: float | None = None  # the sell price before, when it went down
    sector: str = ""
    score: float | None = None
    scores: Mapping[str, float | None] = field(default_factory=dict)  # what it is made of
    currency: str = ""  # of the stock's own market, and what one unit of it was worth in the basket's
    rate: float = 1
    heard: date | None = None  # the day on which the daily news raised the doubt in it
    found: bool = False  # a scan put the stock into the basket, not the user

    def own(self, x: float | None) -> float | None:
        """A price in the currency of the stock's own market, where the broker shows it."""
        return None if x is None else x / self.rate

    def proven(self) -> bool:
        return any(x.startswith(("https://", "http://")) for x in self.sources)


def to_json(c: Case) -> dict[str, Any]:
    return {k: str(v) if isinstance(v, date) else v for k, v in asdict(c).items()}


def from_json(x: Mapping[str, Any]) -> Case:
    known = {f.name for f in fields(Case)}
    y: dict[str, Any] = {k: tuple(v) if isinstance(v, list) else v for k, v in x.items() if k in known}
    y |= {k: date.fromisoformat(y[k]) if y.get(k) else None for k in ("day", "review", "heard")}
    return Case(**y)


def after_splits(c: Case, ratio: float) -> Case:
    """`ratio`: what one share became since the case was made."""
    prices: dict[str, Any] = {
        k: None if (x := getattr(c, k)) is None else x / ratio for k in (*PRICES, "lowered_from")
    }
    return replace(c, **prices)


def checked(said: Mapping[str, Any], price: float | None, today: date) -> tuple[dict[str, Any], list[str]]:
    """The prices and the day that Claude set, without those that can't be right, and why each was left out.
    Prices here are all in one currency. A sell price must be under the price at which it is bought, a target over it."""
    out: dict[str, Any] = {k: None if said.get(k) is None else float(said[k]) for k in PRICES}
    wrong = []
    for k, name in (("buy_at", "buy"), ("sell_below", "sell"), ("sell_above", "target")):
        if out[k] is not None and out[k] <= 0:
            out[k] = None
            wrong.append(f"the {name} price was not over 0")
    # to buy at more than today's price is to buy today
    if out["buy_at"] is not None and price is not None and out["buy_at"] >= price:
        out["buy_at"] = None
    if price is None:
        return {**out, **dict.fromkeys(PRICES), "review": _day(said.get("review"), today, wrong)}, [
            *wrong,
            "the price is unknown, so no price could be checked",
        ]
    start = out["buy_at"] or price
    if out["sell_below"] is not None and out["sell_below"] >= start:
        wrong.append(f"the sell price {out['sell_below']:g} was not under {start:g}")
        out["sell_below"] = None
    if out["sell_above"] is not None and out["sell_above"] <= start:
        wrong.append(f"the target {out['sell_above']:g} was not over {start:g}")
        out["sell_above"] = None
    out["review"] = _day(said.get("review"), today, wrong)
    return out, wrong


def _day(x: Any, today: date, wrong: list[str]) -> date | None:
    try:
        found = date.fromisoformat(str(x))
    except ValueError:
        wrong.append("the review date could not be read")
        return None
    if found <= today:
        wrong.append(f"the review date {found} was not in the future")
        return None
    return found


def follow(new: Case, old: Case | None) -> Case:
    """What stays of the case before. The user's own prices are never replaced by Claude's; a review day that has come is."""
    if not old:
        return new
    same_doubt = new.verdict == old.verdict == "unclear"
    new = replace(new, found=old.found, heard=old.heard if same_doubt else None)
    if new.share is None:  # a check of one stock sets no share
        new = replace(new, share=old.share, share_why=old.share_why)
    if new.error:  # nothing was learnt: what was known stays, with the day it is from
        return replace(old, error=new.error, share=new.share, share_why=new.share_why)
    if old.by == BY_USER:
        kept = {k: getattr(old, k) for k in (*PRICES, "wrong_if", "levels_why", "share", "share_why", "by")}
        due = old.review is not None and old.review <= new.day
        return replace(new, **kept, review=new.review if due else old.review, left_out=())
    if old.sell_below and new.sell_below and new.sell_below < old.sell_below * 0.999:
        return replace(new, lowered_from=old.sell_below)
    return new


def hear(old: Case | None, said: Mapping[str, Any], today: date) -> Case:
    """The case after news that matters: another verdict and why. The prices, the day and the share stay."""
    return replace(
        old or Case(today),
        day=today,
        verdict=said["verdict"],
        summary=said["summary"],
        news=tuple(said["news"]),
        sources=tuple(said["sources"]),
        price_view="",
        for_it=(),
        against_it=(),
        error="",
        heard=today if said["verdict"] == "unclear" else None,
    )


def set_by_user(
    old: Case | None,
    today: date,
    *,
    buy_at: float | None,
    sell_below: float | None,
    sell_above: float | None,
    review: date | None,
    wrong_if: str,
    share: float | None,
) -> Case:
    """The user's own prices, day and share, beside what Claude found. Claude's checks leave them alone from now on."""
    if any(x is not None and x <= 0 for x in (buy_at, sell_below, sell_above)):
        raise Refused("A price has to be over 0")
    if (
        sell_below
        and (low := min((x for x in (buy_at, sell_above) if x), default=None))
        and sell_below >= low
    ):
        raise Refused("The price to sell under has to be lower than the price to buy at and the target")
    if review and review <= today:
        raise Refused("The review day has to be in the future")
    if share is not None and not 0 <= share <= 100:
        raise Refused("The share is in % of the basket, 0 to 100")
    return replace(
        old or Case(today),
        buy_at=buy_at,
        sell_below=sell_below,
        sell_above=sell_above,
        review=review,
        wrong_if=wrong_if.strip(),
        share=share,
        share_why="Your choice",
        levels_why="",
        by=BY_USER,
        left_out=(),
        lowered_from=None,
    )


def reached(c: Case, price: float | None, today: date) -> list[tuple[str, str]]:
    """Why a held stock needs a look, each with its cause: a price or the day has come. Without a price only the day can."""
    out = []
    if price is not None:
        if c.sell_below is not None and price <= c.sell_below:
            out.append(("sell_below", "It is under its sell price"))
        if c.sell_above is not None and price >= c.sell_above:
            out.append(("target", "It reached its target"))
    if c.review is not None and c.review <= today:
        out.append(("review", "Its review day has come"))
    return out
