"""Asks the Python figures and their TypeScript copy (web/src/business) the same and compares every answer: `uv run python ops/compare.py`.

It takes a copy of the real database, and random baskets with everything that can go wrong in them: late and missing prices, splits, withdrawals,
trades that can't be. Nothing is written but a file in a temporary folder. It goes when the Python code goes (docs/no-backend.md).
"""

import argparse
import json
import random
import shutil
import subprocess
import tempfile
from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import asdict, is_dataclass, replace
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from baskets.business import alerts, case, changes, growth, overview, plan, ranking, upload
from baskets.business.case import Case
from baskets.business.growth import Event
from baskets.technical import finder, today
from baskets.technical.config import HOME, currencies
from baskets.technical.store import Store, index_key

REPO = Path(__file__).resolve().parents[1]
TODAY = currencies()["GBP"].today()
ANY = random.Random()
asked: list[dict[str, Any]] = []


def plain(x: Any) -> Any:
    if is_dataclass(x) and not isinstance(x, type):
        return plain(asdict(x))
    if isinstance(x, Mapping):
        return {str(k): plain(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [plain(v) for v in x]
    if isinstance(x, (set, frozenset)):
        return sorted(plain(v) for v in x)
    return str(x) if isinstance(x, date) else x


def ask(name: str, given: dict[str, Any], f: Callable[[], Any]) -> None:
    said = plain(given)  # before: some change what they get
    try:
        answer = {"answer": plain(f())}
    except changes.Refused as e:
        answer = {"refused": str(e)}
    asked.append({"name": name, "given": said, **answer})


def figures(events: list[Event], closes: Any, indexes: Any, day: date) -> None:
    x = {"events": events, "closes": closes, "indexes": indexes, "today": day}
    ask("check", x, lambda: changes.check(events, day))
    if "refused" in asked[-1]:  # never saved, so nobody works out figures from it
        return
    ask("summary", x, lambda: overview.summary(events, closes, indexes, day))
    ask("assets", x, lambda: overview.assets(events, closes, day))
    ask("chart", x, lambda: overview.chart(events, closes, indexes, day))
    ask("moneyLines", x, lambda: overview.money_lines(events, closes, day))
    ask("contributions", x, lambda: overview.contributions(events, closes, day))
    ask("jumps", x, lambda: overview.jumps(events, closes))
    rows, money = overview.assets(events, closes, day)
    pie = [*((r["symbol"], r["value"]) for r in rows), ("Cash", money["value"])]
    ask("slices", {"of": pie, "most": 3}, lambda: overview.slices(pie, 3))
    for symbol in {e.symbol for e in events if e.symbol}:
        ask(
            "stockChart",
            {**x, "symbol": symbol},
            lambda s=symbol: overview.stock_chart(events, closes, s, day),
        )
    for e in events:
        if e.kind == "buy":
            ask("missingCash", {"events": events, "buy": e}, lambda b=e: changes.missing_cash(events, b))


def now(store: Any, basket: dict[str, Any], rules: dict[str, Any], day: date) -> None:
    i = basket["id"]
    ask(
        "now",
        {
            "events": store.events(i), "closes": store.prices(i), "names": {s: a.name for s, a in store.assets(i).items()},
            "cases": {s: case.to_json(c) for s, c in store.cases(i).items()},
            "bounds": today.bounds(rules), "today": day,
        },
        lambda: today.now(store, basket, rules),
    )  # fmt: skip


def real(home: Path) -> int:
    """Every basket of a copy of the database, today and on each of the last days."""
    with tempfile.TemporaryDirectory() as d:
        for f in home.glob("baskets.db*"):
            shutil.copy(f, d)
        store = Store(Path(d))
        for b in store.baskets():
            i, saved, day = b["id"], store.prices(0), currencies()[b["currency"]].today()
            indexes = {
                x["symbol"]: saved.get(index_key(x["symbol"], b["currency"]), {}) for x in b["indexes"]
            }
            for back in range(5):
                figures(store.events(i), store.prices(i), indexes, day - timedelta(days=back))
            now(store, b, finder.rules_of(store, i).model_dump(), day)
            for c in store.cases(i).values():
                cases(c, day)
        return len(store.baskets())


# --- random


def walk(days: list[date], price: float) -> dict[date, float]:
    out = {}
    for d in days:
        price *= 1 + ANY.gauss(0.0005, 0.02)
        if ANY.random() < 0.02:  # near what looks like a split
            price *= ANY.choice([0.5, 0.57, 0.6, 1.65, 1.75, 1.85, 2])
        if ANY.random() < 0.7:  # weekends and holidays
            out[d] = round(price, 2)
    return out


def a_basket() -> tuple[list[Event], dict[str, dict[date, float]], dict[str, dict[date, float]]]:
    """Mostly what could have happened, and sometimes what could not."""
    days = [TODAY - timedelta(days=x) for x in range(ANY.randint(3, 90), -1, -1)]
    closes = {s: walk(days, ANY.uniform(2, 900)) for s in "ABCDEF"[: ANY.randint(1, 6)]}
    for s in closes:
        if ANY.random() < 0.15:  # known late, or never
            closes[s] = {d: x for d, x in closes[s].items() if d > ANY.choice(days)}
    if ANY.random() < 0.1:
        closes.pop(ANY.choice(list(closes)))
    events, book = list[Event](), growth.Book()
    symbols = "ABCDEF"[: max(1, len(closes))]

    def add(day: date, kind: growth.Kind, amount: float = 0, symbol: str = "", quantity: float = 0) -> None:
        e = Event(len(events) + 1, day, kind, round(amount, 2), symbol, quantity)
        events.append(e)
        book.add(e)

    add(days[0], "money_in", ANY.choice([500, 10_000, 250_000.55]))
    for d in sorted(ANY.choices(days, k=ANY.randint(0, 25))):
        kind, symbol = ANY.random(), ANY.choice(symbols)
        have = book.held.get(symbol, 0)
        price = closes.get(symbol, {}).get(d, 50)
        if kind < 0.45 and book.cash > 1:
            spend = book.cash * ANY.uniform(0.05, 0.6)
            quantity = spend / price if ANY.random() < 0.4 else float(max(1, int(spend / price)))
            if quantity * price <= book.cash or ANY.random() < 0.1:
                add(d, "buy", max(0.01, quantity * price), symbol, quantity)
        elif kind < 0.65 and have:
            quantity = have if ANY.random() < 0.4 else have * ANY.uniform(0.1, 0.9)
            add(d, "sell", max(0.01, quantity * price), symbol, quantity)
        elif kind < 0.72 and any(e.kind == "buy" and e.symbol == symbol for e in events):
            add(d, "dividend", ANY.uniform(1, 50), symbol)
        elif kind < 0.8:
            ratio = ANY.choice([2, 5, 10, 0.5, 1.5])
            add(d, "split", 0, symbol, ratio)
            if ANY.random() < 0.7 and symbol in closes:
                closes[symbol] = {x: p / ratio if x >= d else p for x, p in closes[symbol].items()}
        elif kind < 0.9:
            add(d, "money_in", ANY.uniform(10, 5000))
        elif book.cash > 1:
            add(d, "money_out", book.cash if ANY.random() < 0.4 else book.cash * ANY.uniform(0.1, 0.9))
    if ANY.random() < 0.15:  # out of order, too much, too early
        e = ANY.choice(events)
        wrong = [{"day": TODAY + timedelta(days=1)}, {"amount": e.amount * 50}, {"quantity": e.quantity * 3}, {"amount": 0}, {"day": days[0]}]  # fmt: skip
        events[events.index(e)] = replace(e, **ANY.choice(wrong))
    indexes = {x: walk(days, 100) for x in ("^I", "J")[: ANY.randint(0, 2)]}
    if ANY.random() < 0.2:
        indexes["LATE"] = {d: 5.0 for d in days[len(days) // 2 :]}
    return events, closes, indexes


def maybe(x: Any, chance: float = 0.5) -> Any:
    return x if ANY.random() < chance else None


def a_case(price: float) -> Case:
    day = TODAY - timedelta(days=ANY.randint(0, 20))
    verdict = ANY.choice(["fits", "wait", "skip", "stands", "stands", "fits", "unclear", "broken", ""])
    return Case(
        day, verdict, ANY.choice(["Fine", ""]), sources=ANY.choice([("https://a.b",), ("heard it",), ()]),
        error=ANY.choice(["", "", "", "limit reached"]), share=ANY.choice([None, 0, 5, 8.5, 12, 20, 40]), share_why=ANY.choice(["", "Best"]),
        buy_at=maybe(price * ANY.uniform(0.8, 1.1), 0.3), sell_below=maybe(price * ANY.uniform(0.6, 1.02)),
        sell_above=maybe(price * ANY.uniform(0.98, 1.5)), review=maybe(TODAY + timedelta(days=ANY.randint(-3, 60))),
        by=ANY.choice([case.BY_USER, case.BY_CLAUDE]), sector=ANY.choice(["Cars", "Banks", "Energy", ""]), score=maybe(ANY.uniform(0, 100)),
        rate=ANY.choice([1, 0.74]), heard=maybe(day, 0.2), found=ANY.random() < 0.5, lowered_from=maybe(price, 0.1),
    )  # fmt: skip


def bounds() -> dict[str, Any]:
    return {
        "stocks": ANY.randint(1, 8), "max_share": ANY.choice([10, 20, 33.3, 100]), "max_sector": ANY.choice([20, 35, 100]),
        "min_cash": ANY.choice([0, 5, 20]), "part_shares": ANY.random() < 0.4,
    }  # fmt: skip


def cases(c: Case, day: date) -> None:
    price = maybe(ANY.uniform(5, 200), 0.9)
    said = {
        k: maybe(ANY.choice([-1, 0, 5, 60, 95.123456, 120, 150000])) for k in case.PRICES
    } | {"review": ANY.choice([str(day), str(day + timedelta(days=9)), "soon", None])}  # fmt: skip
    old, x = maybe(a_case(100), 0.8), case.to_json(c)
    ask("checked", {"said": said, "price": price, "today": day}, lambda: case.checked(said, price, day))
    ask("follow", {"now": x, "old": old and case.to_json(old)}, lambda: case.follow(c, old))
    ask("afterSplits", {"case": x, "ratio": 3}, lambda: case.after_splits(c, 3))
    ask("reached", {"case": x, "price": price, "today": day}, lambda: case.reached(c, price, day))
    news = {"verdict": ANY.choice(["unclear", "broken"]), "summary": "Hm", "news": ["a"], "sources": ["b"]}
    ask("hear", {"old": x, "said": news, "today": day}, lambda: case.hear(c, news, day))
    own = {k: maybe(ANY.choice([0, 80, 95, 95, 130])) for k in case.PRICES}
    own |= {"review": maybe(day + timedelta(days=ANY.randint(0, 5))), "wrong_if": " x ", "share": ANY.choice([None, 0, 15, 101])}  # fmt: skip
    ask("setByUser", {"old": x, "own": own, "today": day}, lambda: case.set_by_user(c, day, **own))


def a_plan() -> None:
    while True:
        events, closes, _ = a_basket()
        with suppress(changes.Refused):
            changes.check(events, TODAY)
            break
    symbols = "ABCDEFGH"
    prices = {**closes, **{s: {TODAY - timedelta(days=ANY.choice([0, 1, 4, 5, 6, 9])): 50.0} for s in "GH"}}
    store = SimpleNamespace(
        events=lambda _: events,
        prices=lambda _: prices,
        assets=lambda _: {s: SimpleNamespace(name=f"{s} plc") for s in symbols},
        cases=lambda _: made,
    )
    made = {
        s: a_case(list(prices[s].values())[-1] if prices.get(s) else 50)
        for s in symbols
        if ANY.random() < 0.85
    }
    now(store, {"id": 1, "currency": "GBP"}, bounds(), TODAY)


def stocks_of_a_plan() -> None:
    """Straight to the plan, where values are not tied to events: near every limit."""
    some = []
    for s in "ABCDEFGHIJ"[: ANY.randint(1, 10)]:
        price = ANY.choice([None, 10, 33.33, 60, 1083.36])
        quantity = ANY.choice([0, 0, 1, 2, 40, 7.35])
        value = None if price is None or not quantity else quantity * price
        some.append(plan.Stock(s, s, quantity, value, maybe(5.0), price, ANY.random() < 0.1, maybe(TODAY - timedelta(days=30)), maybe(a_case(price or 50), 0.9)))  # fmt: skip
    cash = ANY.choice([0, 50, 900, 5000.5])
    worth = [s.value for s in some if s.quantity]
    whole = None if None in worth else sum(x or 0 for x in worth) + cash
    limits = bounds()
    given = [{**plain(s), "case": s.case and case.to_json(s.case)} for s in some]
    ask(
        "decide",
        {"stocks": given, "cash": cash, "value": whole, "bounds": limits, "today": TODAY},
        lambda: plan.decide(some, cash, whole, plan.Bounds(**limits), TODAY),
    )


FIGURES = (
    "pe",
    "pb",
    "ev_to_ebitda",
    "cash_yield",
    "roe",
    "operating_margin",
    "debt_to_equity",
    "sales_growth_quarter",
)
FIGURES += ("profit_growth_quarter", "earnings_per_share")


def a_scan(size: int) -> None:
    """Prices with a common part, so that some move together; figures with gaps, losses and ties."""
    days = [TODAY - timedelta(days=x) for x in range(420, -1, -1) if x % 7 < 5]
    common = {d: ANY.gauss(0, 0.01) for d in days}
    found, moves = [], {}
    for i in range(size):
        price, beta, own, closes = (
            ANY.uniform(5, 500),
            ANY.choice([0, 1, 1, 3]),
            ANY.choice([0.002, 0.02]),
            {},
        )
        for d in days[ANY.choice([0, 0, 0, 0, 100, 200]) :]:
            price *= 1 + beta * common[d] + ANY.gauss(0, own)
            if ANY.random() < 0.98:
                closes[d] = price
        f = {k: maybe(round(ANY.gauss(12, 12), ANY.choice([0, 2])), 0.85) for k in FIGURES}
        f |= {
            "name": f"S{i}",
            "sector": ANY.choice(["Tech", "Tech", "Banks", "Cars", None]),
            "price": maybe(price, 0.95),
        }
        c = ranking.Candidate(f"S{i}", f, closes, maybe(ANY.uniform(1e5, 1e8), 0.95), 1e6)
        found.append(c)
        moves[c.symbol] = ranking.returns(closes)
    names = [c.symbol for c in found]
    held = {s: ANY.choice(["Tech", "Banks", ""]) for s in ANY.sample(names, 2)}
    own = set(ANY.sample(names, 3)) - held.keys()
    weights = {k: ANY.choice([0, 1, 2, 3]) for k in ranking.SCORES}
    against = {s: "Not for this" for s in ANY.sample(names, 3)}
    angles = {s: ANY.sample(["cheap", "growing", "strong"], ANY.randint(1, 2)) for s in names}
    fits, most = ranking.Basket(held, ANY.randint(2, 9)), ANY.randint(2, 12)
    peers = ranking.score(found[:5], [], [])

    def scan() -> dict[str, Any]:
        rows = ranking.score(found[5:], held, own, weights, peers)
        for r in rows:
            r.angles = angles[r.symbol]
        short = [r.symbol for r in ranking.shortlist(rows, fits, moves, most, against)]
        first = plain(rows)
        picks = [r.symbol for r in ranking.pick([r for r in rows if not r.held], fits, moves, against)]
        medians = ranking.sector_medians([r.measures for r in rows])
        shares = {s: 0.2 for s in picks}
        return {
            "short": short, "first": first, "picks": picks, "rows": rows, "medians": medians,
            "usual": ranking.usual(found, ("pe", "roe")), "levels": [ranking.price_levels(c) for c in found],
            "volatility": plan.basket_volatility(shares, moves),
        }  # fmt: skip

    given = {"found": found, "held": held, "own": own, "weights": weights, "against": against, "angles": angles, "stocks": fits.stocks, "most": most}  # fmt: skip
    ask("scan", given, scan)


def an_alert() -> None:
    def some(n: int) -> list[alerts.Alert]:
        day = TODAY - timedelta(days=1)
        return [
            alerts.Alert(ANY.choice("ABC"), ANY.choice(["trim", "review"]), "look", "", i + 1, gone=ANY.choice([None, day, TODAY]))
            for i in range(ANY.randint(0, n))
        ]  # fmt: skip

    saved, unsure = some(6), set(ANY.sample("ABC", ANY.randint(0, 2)))
    found = {(a.symbol, a.cause): a for a in some(4)}
    given = {"saved": saved, "now": list(found.values()), "unsure": unsure, "today": TODAY}
    ask("compare", given, lambda: alerts.compare(saved, found, unsure, TODAY))


def an_upload() -> None:
    line = [
        "2026-12-24, 100.5",
        '2026-12-23;"1,234.50"',
        "2026-12-22\t99",
        "2026-12-21,",
        "2026-02-30, 5",
        "24/12/2026, 5",
        "2026-12-20, -1",
    ]
    line += [
        "2026-12-19, 1e3",
        "2026-12-18, 0x10",
        "2026-12-17, 1, 2",
        "2026-12-16",
        "2026-12-15, nan",
        "2026-12-14, .5",
        "",
        "Date,Price",
    ]
    text = "\n".join(
        ANY.sample(line[:4] + line[-4:-3], ANY.randint(0, 4)) + ANY.sample(line, ANY.randint(0, 1))
    )
    ask("read", {"text": text}, lambda: upload.read(text))


def main() -> int:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--home", type=Path, default=HOME, help="where the real data is; only a copy is opened")
    a.add_argument("--random", type=int, default=400, help="how many random baskets")
    a.add_argument("--seed", type=int, default=1)
    a.add_argument("--web", type=Path, default=REPO / "web", help="where the TypeScript is")
    o = a.parse_args()
    ANY.seed(o.seed)
    print(f"{real(o.home)} real baskets: {len(asked)} questions")
    for i in range(o.random):
        figures(*a_basket(), TODAY)
        cases(a_case(100), TODAY)
        a_plan()
        stocks_of_a_plan()
        an_alert()
        an_upload()
        if i % 20 == 0:
            a_scan(40)
    with tempfile.TemporaryDirectory() as d:
        file = Path(d) / "asked.json"
        file.write_text(json.dumps(asked, allow_nan=False))
        return subprocess.run(["node", "compare.mjs", str(file)], cwd=o.web).returncode


if __name__ == "__main__":
    raise SystemExit(main())
