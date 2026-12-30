"""Yahoo and Claude without a network, for compare_routes.py: made-up companies, and answers that are mostly right and sometimes not.

What they said goes to the page's own version too, which has to ask the same: `web/compare-routes.mjs` finds each answer by what was asked.
"""

import json
import random
import re
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from zoneinfo import ZoneInfo

import pandas as pd
import yfinance

from baskets.advisor import belongs, comparison, holding, news, opinion, rules, strategy
from baskets.technical import yahoo
from baskets.technical.config import markets

companies: dict[
    str, dict[str, Any]
] = {}  # by Yahoo's symbol: what it answers, `summary`, `quote` and `chart`
screens: list[dict[str, Any]] = []  # `asked` and `said`
answers: dict[str, dict[str, Any]] = {}  # by `normal`
questions: dict[str, dict[str, Any]] = {}  # as they were asked
QUESTIONS = {
    q.QUESTION.system: q.__name__.split(".")[-1]
    for q in (belongs, comparison, holding, news, opinion, rules, strategy)
}
OF = {
    "market_cap": "intradaymarketcap", "pe": "peratio.lasttwelvemonths", "roe": "returnonequity.lasttwelvemonths",
}  # fmt: skip


def chart(any_: random.Random, zone: str, days: int, volume: float) -> dict[str, Any]:
    today = datetime.now(ZoneInfo(zone)).replace(hour=9, minute=0, second=0, microsecond=0)
    at, closes, volumes, price = [], [], [], any_.uniform(5, 500)
    drift, wobble = any_.uniform(-0.001, 0.0015), any_.uniform(0.005, 0.03)
    for back in range(days, -1, -1):
        d = today - timedelta(days=back)
        if d.weekday() >= 5:
            continue
        price *= 1 + any_.gauss(drift, wobble)
        at.append(int(d.timestamp()))
        closes.append(None if any_.random() < 0.004 else price)
        volumes.append(None if any_.random() < 0.004 else int(volume * any_.uniform(0.5, 2) / price))
    return {
        "meta": {"exchangeTimezoneName": zone},
        "timestamp": at,
        "indicators": {
            "quote": [{"close": closes, "volume": volumes}],
            "adjclose": [{"adjclose": [x and x * 0.98 for x in closes]}],
        },
    }


def world(any_: random.Random, names: dict[str, list[str]]) -> None:
    """The stocks of the sessions, and others to find."""
    sectors = {s: yahoo.industries()[s][:2] for s in yahoo.sectors()[:3]}
    for code, m in markets().items():
        for n, short in enumerate([*names[code], *(f"X{i}" for i in range(22))]):
            symbol = short.replace(".", "-").rstrip("-") + m.suffix
            sector = any_.choice(list(sectors))
            cap, pence = any_.uniform(1e8, 1e12), code == "GBP" and any_.random() < 0.9
            own = "GBp" if pence else code if any_.random() < 0.95 else "CAD"
            maybe = lambda x: None if any_.random() < 0.12 else x  # noqa: E731
            # the first ten of X are the same companies in each market
            name = (
                f"{short} Company plc" if n >= len(names[code]) + 10 else f"The {short} Company {code} Inc."
            )
            if len(names[code]) <= n < len(names[code]) + 10:
                name = f"{short} Group{any_.choice([' plc', ', Inc.', ' N.V.', ''])}"
            zone = m.timezone
            days = 730 if any_.random() < 0.93 else any_.choice([150, 260])
            companies[symbol] = {
                "summary": {
                    "summaryDetail": {
                        "marketCap": round(cap),
                        "forwardPE": 1.5,
                        "averageVolume": 5000,
                        "currency": own,
                    },
                    "defaultKeyStatistics": {
                        "priceToBook": 700.5,
                        "trailingEps": maybe(any_.uniform(-9, 90)),
                        "enterpriseToEbitda": maybe(any_.uniform(-5, 40)),
                        "profitMargins": 0.01,
                    },
                    "financialData": {
                        "currentPrice": maybe(any_.uniform(5, 4000)),
                        "freeCashflow": maybe(round(cap * any_.uniform(-0.05, 0.2))),
                        "debtToEquity": maybe(any_.uniform(0, 300)),
                        "currentRatio": maybe(1.25),
                        "returnOnEquity": maybe(any_.uniform(-0.2, 0.6)),
                        "profitMargins": maybe(any_.uniform(-0.2, 0.4)),
                        "operatingMargins": maybe(any_.uniform(-0.2, 0.5)),
                        "revenueGrowth": maybe(any_.uniform(-0.3, 0.8)),
                        "earningsGrowth": maybe(any_.uniform(-0.9, 2)),
                        "financialCurrency": any_.choice([code, code, code, "USD"]),
                    },
                    "assetProfile": {
                        "sector": maybe(sector),
                        "industry": any_.choice(sectors[sector]),
                        "longBusinessSummary": f"{name} makes things. " * 20,
                    },
                },
                "quote": {
                    "symbol": symbol,
                    "longName": name,
                    "currency": own,
                    "marketCap": round(cap),
                    "trailingPE": maybe(any_.uniform(3, 90)),
                    "forwardPE": maybe(any_.uniform(3, 60)),
                    "priceToBook": maybe(any_.uniform(0.3, 20)),
                    "dividendYield": maybe(any_.uniform(0, 9)),
                    "fiftyTwoWeekChangePercent": any_.uniform(-50, 90),
                    "fiftyTwoWeekHigh": 900.25,
                    "earningsTimestampStart": any_.choice([None, 1_800_000_000]),
                },
                "chart": chart(
                    any_, zone, days, any_.choice([1e6, 5e7, 5e7, 5e9, 5e9]) * (100 if pence else 1)
                ),
            }
    # some that Yahoo has only half of
    for s in any_.sample(sorted(companies), 4):
        companies[s][any_.choice(["quote", "chart"])] = None
    for s in ("^FTSE", "^NDX", "^GDAXI", "^GSPC", "^CRSLDX", "VWRP.L"):
        companies.setdefault(s, {"chart": chart(any_, "Europe/London", 730, 0)})
    for a in markets():
        for b in markets():
            if a != b:
                flat = chart(any_, "Europe/London", 7, 0)
                flat["indicators"].pop("adjclose")
                flat["indicators"]["quote"][0]["close"] = [
                    1.2 + len(companies) / 1000 for _ in flat["timestamp"]
                ]
                companies[f"{a}{b}=X"] = {"chart": flat}


def info(symbol: str) -> dict[str, Any]:
    """As the library puts Yahoo's two answers together."""
    x = companies.get(symbol)
    if not x or not x.get("quote"):
        raise RuntimeError(f"no quote of {symbol}")
    out: dict[str, Any] = {}
    for part in (*x["summary"].values(), x["quote"]):
        out |= {k: v for k, v in part.items() if v is not None}
    return out


def download(symbols: list[str], period: str, **_: Any) -> Any:
    days = {"2y": 731, "1y": 365, "7d": 7}[period]
    since = (datetime.now(UTC) - timedelta(days=days)).timestamp()
    closes, volumes = {}, {}
    for s in symbols:
        x = (companies.get(s) or {}).get("chart")
        if not x:  # the library has a column for it, without a price
            closes[s] = volumes[s] = pd.Series(dtype=float)
            continue
        zone = ZoneInfo(x["meta"]["exchangeTimezoneName"])
        [quote], adjusted = x["indicators"]["quote"], x["indicators"].get("adjclose")
        rows = [
            (pd.Timestamp(datetime.fromtimestamp(t, zone).date()), c, v)
            for t, c, v in zip(
                x["timestamp"],
                adjusted[0]["adjclose"] if adjusted else quote["close"],
                quote["volume"],
                strict=True,
            )
            if t >= since
        ]
        closes[s] = pd.Series({d: c for d, c, _ in rows}, dtype=float)
        volumes[s] = pd.Series({d: v for d, _, v in rows}, dtype=float)
    return pd.concat({"Close": pd.DataFrame(closes), "Volume": pd.DataFrame(volumes)}, axis=1).sort_index()


def passes(tree: dict[str, Any], x: dict[str, Any]) -> bool:
    kind, of = tree["operator"], tree["operands"]
    if kind in ("AND", "OR"):
        return (all if kind == "AND" else any)(passes(t, x) for t in of)
    mine = x.get(of[0])
    if mine is None or kind == "EQ":
        return mine is not None and bool(mine == of[1])
    return bool(mine >= of[1] if kind == "GTE" else mine <= of[1])


def screen(asked: Any, size: int, **_: Any) -> dict[str, Any]:
    tree = asked.to_dict()
    region = tree["operands"][0]["operands"][1]
    m = next(m for m in markets().values() if m.region == region)
    found = []
    for s, x in companies.items():
        if not x.get("quote") or not (s.endswith(m.suffix) if m.suffix else "." not in s):
            continue
        profile, q = x["summary"]["assetProfile"], x["quote"]
        roe = x["summary"]["financialData"]["returnOnEquity"]
        known = {
            "region": region, "exchange": m.exchanges[0], "sector": profile["sector"], "industry": profile["industry"],
            OF["market_cap"]: q["marketCap"], OF["pe"]: q["trailingPE"], OF["roe"]: roe and roe * 100,
        }  # fmt: skip
        if passes(tree, known):
            found.append({"symbol": s, "longName": q["longName"], "marketCap": q["marketCap"]})
    found.sort(key=lambda x: -x["marketCap"])
    said = {"total": len(found), "quotes": found[:size]}
    if not any(x["asked"] == tree for x in screens):
        screens.append({"asked": tree, "said": said})
    return said


fake_yfinance = SimpleNamespace(
    EquityQuery=yfinance.EquityQuery,
    screen=screen,
    download=download,
    Ticker=lambda s: SimpleNamespace(info=info(s)),
)


# --- Claude


def normal(text: str) -> str:
    """The same for two that differ only in the last digits of a number, in spaces or in the order of the medians."""
    rounded = re.sub(r"(?<![\w.])\d+(\.\d+)?(e[+-]?\d+)?", lambda x: f"{float(x[0]):.3g}", text)
    # the order of the medians says nothing
    medians = r'("median_of_its_sector": \{)([^}]*)'
    rounded = re.sub(medians, lambda x: x[1] + ",".join(sorted(re.split(r",\s*", x[2].strip()))), rounded)
    return re.sub(r"\s+", "", rounded)


def ask(prompt: str, system: str, *_: Any) -> tuple[dict[str, Any], int]:
    """The same to the same question."""
    key = normal(system + prompt)
    if key not in answers:
        any_ = random.Random(key)
        if "nothing works" in prompt or any_.random() < 0.06:
            answers[key] = {"error": "limit reached"}
        else:
            said = answer(QUESTIONS[system], prompt, any_)
            answers[key] = {"answer": said, "searches": 0 if any_.random() < 0.03 else 2}
    x = answers[key]
    questions[system + prompt] = {"prompt": prompt, "system": system, **x}
    if "error" in x:
        raise RuntimeError(x["error"])
    return x["answer"], x["searches"]


def told(prompt: str) -> list[dict[str, Any]]:
    return [json.loads(x) for x in prompt.splitlines() if x.startswith('{"symbol"')]


def answer(name: str, prompt: str, any_: random.Random) -> dict[str, Any]:
    some = lambda *x: list(any_.sample(x, any_.randint(0, len(x))))  # noqa: E731
    if name == "strategy":
        return {
            "text": "Cheap",
            "value": any_.choice([3, 7]),
            "quality": 1,
            "growth": 0,
            "trend": 2,
            "unclear": "",
        }
    if name == "rules":
        industries = [x for s in yahoo.sectors()[:3] for x in yahoo.industries()[s][:2]]
        return {
            "angles": [
                {
                    "name": any_.choice(["Cheap", "Fast", " "]),
                    "why": "It says so",
                    "filters": some(
                        {"field": "pe", "min": None, "max": any_.choice([20, 45.5]), "why": "cheap"},
                        {"field": "market_cap", "min": 5e8, "max": None, "why": "large"},
                        {"field": "roe", "min": 5, "max": None, "why": "good"},
                        {"field": "pe", "min": None, "max": None, "why": "nothing"},
                    ),
                    "sectors": some(yahoo.sectors()[0]) + (["Shops"] if any_.random() < 0.1 else []),
                    "industries": some(*industries),
                }
                for _ in range(any_.randint(0, 3))
            ],
            "not_covered": some("export orders"),
        }
    if name == "belongs":
        rows = [x["symbol"] for x in told(prompt)]
        out = any_.sample(rows, len(rows) // 5) + some("MADEUP")
        return {"out": [{"symbol": s, "why": "It sells shoes"} for s in out]}
    if name == "comparison":
        rows = told(prompt)
        held = [x["symbol"] for x in rows if x["held"]]
        shares = [
            {"symbol": x["symbol"], "share": any_.choice([0, 5, 8.5, 12, 30, 140, -3]), "why": "Good"}
            for x in rows
            if any_.random() < 0.95
        ]
        weaker = [{"held": any_.choice([*held, "MADEUP"]), "new": rows[-1]["symbol"], "why": "Slower"}]
        return {"summary": "All alike", "overlaps": some("Oil"), "weaker": weaker, "shares": shares}
    source = some("https://a.example/1", "not a link")
    today = datetime.now(UTC).date()
    said = {"news": some("29 Dec: orders", "Results"), "sources": source, "summary": "Because"}
    if name == "news":
        return {**said, "verdict": any_.choice(["nothing", "stands", "unclear", "broken"])}
    found = re.search(r'"price": ([\d.]+)', prompt)
    price = float(found[1]) if found else 10.0
    at = lambda *x: any_.choice([None, *(round(price * y, 2) for y in x)])  # noqa: E731
    more = (
        {}
        if name == "holding"
        else {"for_it": some("Cheap"), "against_it": some("Debt"), "price_view": "fair"}
    )
    verdicts = (
        ["fits", "fits", "fits", "wait", "skip"]
        if name == "opinion"
        else ["stands", "stands", "unclear", "broken"]
    )
    return {
        **said,
        **more,
        "verdict": any_.choice([*verdicts, "perhaps"] if any_.random() < 0.1 else verdicts),
        "buy_at": at(0.9, 1.1, 0.5),
        "sell_below": at(0.8, 0.7, 1.2),
        "sell_above": at(1.5, 1.3, 0.9),
        "review": any_.choice(
            [str(today + timedelta(days=30)), str(today + timedelta(days=30)), str(today), "soon"]
        ),
        "wrong_if": "It loses orders",
        "levels_why": "The low",
    }
