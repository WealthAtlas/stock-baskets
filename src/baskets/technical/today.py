"""What to do now in one basket: puts together what is saved (trades, prices, cases, limits) for `business.plan`, at every look."""

from dataclasses import asdict
from datetime import date, timedelta
from typing import Any

from baskets.business import overview, plan
from baskets.business.case import Case, to_json
from baskets.business.growth import Event
from baskets.technical.config import currencies
from baskets.technical.store import Store

OLD = timedelta(days=5)  # a price from before that is not acted on: longer than a weekend with holidays


def held_since(events: list[Event]) -> dict[str, date]:
    """The first buy of what is held now, after the last time that all of it was sold."""
    since: dict[str, date] = {}
    have: dict[str, float] = {}
    for e in sorted(events, key=lambda e: (e.day, e.kind != "split")):
        if e.kind == "buy":
            since.setdefault(e.symbol, e.day)
            have[e.symbol] = have.get(e.symbol, 0) + e.quantity
        elif e.kind == "split" and e.symbol in have:
            have[e.symbol] *= e.quantity
        elif e.kind == "sell" and e.symbol in have:
            have[e.symbol] -= e.quantity
            if have[e.symbol] < 1e-6:
                since.pop(e.symbol, None)
    return since


def bounds(rules: dict[str, Any]) -> plan.Bounds:
    names = ("stocks", "max_share", "max_sector", "min_cash", "part_shares")
    return plan.Bounds(**{k: rules[k] for k in names})


def decide(store: Store, basket: dict[str, Any], rules: dict[str, Any]) -> tuple[plan.Plan, dict[str, Case]]:
    """The plan, and the case of each stock."""
    i, today = basket["id"], currencies()[basket["currency"]].today()
    events, prices, known = store.events(i), store.prices(i), store.assets(i)
    cases, since = store.cases(i), held_since(events)
    rows, money = overview.assets(events, prices, today)
    held = {x["symbol"]: x for x in rows}
    sold = {
        e.symbol: e.day
        for e in sorted(events, key=lambda e: e.day)
        if e.kind == "sell" and e.symbol not in held
    }
    stocks = []
    for s, a in known.items():
        # sold ones stay in the changelog; they are followed again only when a later scan picks them
        if s in sold and not (s in cases and cases[s].day > sold[s]):
            continue
        days = prices.get(s, {})
        last = max((d for d in days if d <= today), default=None)
        x = held.get(s, {})
        stocks.append(
            plan.Stock(
                symbol=s,
                name=a.name,
                quantity=x.get("quantity", 0),
                value=x.get("value"),
                growth=x.get("growth"),
                price=days[last] if last else None,
                old=bool(last and last < today - OLD),
                since=since.get(s),
                case=cases.get(s),
            )
        )
    value = overview.summary(events, prices, {}, today)["value"]
    return plan.decide(stocks, money["value"], value, bounds(rules), today), cases


def now(store: Store, basket: dict[str, Any], rules: dict[str, Any]) -> dict[str, Any]:
    """The plan as the pages and Claude's tools get it."""
    made, cases = decide(store, basket, rules)

    def row(x: plan.Line) -> dict[str, Any]:
        out = {k: v for k, v in asdict(x).items() if k not in ("causes", "price_known")}
        return {**out, "case": shown(cases.get(x.symbol))}

    return {
        "lines": [row(x) for x in made.lines],
        "to_do": sum(x.verdict in plan.TO_DO for x in made.lines),
        "at_risk": made.at_risk,
        "no_sell_price": made.no_sell_price,
    }


def shown(c: Case | None) -> dict[str, Any] | None:
    """With each price in the stock's own currency too, for the broker."""
    if not c:
        return None
    return {**to_json(c), "own": {k: c.own(getattr(c, k)) for k in ("buy_at", "sell_below", "sell_above")}}
