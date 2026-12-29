"""Finding stocks: the only file that knows Yahoo's screener, through the library `yfinance`. It is not an official API and can
break without notice; a basket's growth doesn't depend on it. Every percentage here is in percent."""

import logging
import math
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from statistics import median
from typing import Any

import yfinance

from baskets.business.changes import Refused
from baskets.business.ranking import Candidate
from baskets.technical import logs
from baskets.technical.config import Currency

MOST = 250  # candidates in one scan, the largest companies first. Also the most that Yahoo gives at once
THREADS = 6
log = logging.getLogger("baskets.yahoo")

# name -> Yahoo's own field, and what it means
FIELDS = {
    "market_cap": ("intradaymarketcap", "in the currency of the market"),
    "pe": ("peratio.lasttwelvemonths", "price to earnings, last 12 months"),
    "pb": ("pricebookratio.quarterly", "price to book"),
    "peg": ("pegratio_5y", "P/E to expected growth. Few companies have it"),
    "debt_to_equity": ("totaldebtequity.lasttwelvemonths", "%: 100 is as much debt as equity"),
    "current_ratio": ("currentratio.lasttwelvemonths", "current assets to current liabilities"),
    "roe": ("returnonequity.lasttwelvemonths", "return on equity, %"),
    "net_margin": ("netincomemargin.lasttwelvemonths", "%"),
    "sales_growth": ("totalrevenues1yrgrowth.lasttwelvemonths", "%, last 12 months on the 12 before"),
    "profit_growth": ("netincome1yrgrowth.lasttwelvemonths", "%, last 12 months on the 12 before"),
    "dividend_yield": ("forward_dividend_yield", "%"),
    "change_52w": ("fiftytwowkpercentchange", "price change over 52 weeks, %"),
    "daily_volume": ("avgdailyvol3m", "shares a day, average of 3 months"),
}


def sectors() -> list[str]:
    return sorted(yfinance.EquityQuery("eq", ["region", "us"]).valid_values["sector"])


def industries() -> dict[str, list[str]]:
    """By sector."""
    known = yfinance.EquityQuery("eq", ["region", "us"]).valid_values["industry"]
    return {sector: sorted(known[sector]) for sector in sorted(known)}


def query(c: Currency, filters: list[dict[str, Any]], in_sectors: list[str], in_industries: list[str]) -> Any:
    """A stock passes when it is in one of the sectors or one of the industries, and passes every filter."""
    q = yfinance.EquityQuery
    parts = [q("eq", ["region", c.region]), q("is-in", ["exchange", *c.exchanges])]
    if unknown := set(in_sectors) - set(sectors()):
        raise Refused(f"No such sector: {', '.join(sorted(unknown))}. There are: {', '.join(sectors())}")
    if unknown := set(in_industries) - {x for some in industries().values() for x in some}:
        raise Refused(f"No such industry: {', '.join(sorted(unknown))}")
    where = [q("is-in", [k, *x]) for k, x in (("sector", in_sectors), ("industry", in_industries)) if x]
    if where:
        parts.append(q("or", where) if len(where) > 1 else where[0])
    for f in filters:
        if f["field"] not in FIELDS:
            raise Refused(f"No such filter: {f['field']}. There are: {', '.join(FIELDS)}")
        if f.get("min") is None and f.get("max") is None:
            raise Refused(f"{f['field']} needs a min, a max or both")
        name = FIELDS[f["field"]][0]
        if f.get("min") is not None:
            parts.append(q("gte", [name, f["min"]]))
        if f.get("max") is not None:
            parts.append(q("lte", [name, f["max"]]))
    return q("and", parts)


def screen(
    c: Currency, filters: list[dict[str, Any]], in_sectors: list[str], in_industries: list[str]
) -> tuple[int, dict[str, str]]:
    """How many stocks pass all filters, and the largest of them with their names. One for which Yahoo lacks a filtered figure does not pass."""
    asked = query(c, filters, in_sectors, in_industries)
    found = logs.call(
        "Yahoo",
        f"screen {c.market}",
        lambda: yfinance.screen(asked, size=MOST, sortField=FIELDS["market_cap"][0], sortAsc=False),
        lambda x: f"{x['total']} stocks pass",
        {"filters": filters, "sectors": in_sectors, "industries": in_industries},
    )
    return found["total"], {
        x["symbol"]: x.get("longName") or x.get("shortName") or "" for x in found["quotes"]
    }


def everything(c: Currency) -> list[dict[str, str]]:
    """Symbol and name of every stock of the market in its currency, the largest first."""
    out: dict[str, str] = {}
    start = 0
    while True:
        page = yfinance.screen(
            query(c, [], [], []), size=MOST, offset=start, sortField=FIELDS["market_cap"][0], sortAsc=False
        )
        for x in page["quotes"]:
            name = x.get("longName") or x.get("shortName")
            currency = "GBP" if x.get("currency") == "GBp" else x.get("currency")
            if name and currency == c.code and x.get("quoteType") == "EQUITY":
                out.setdefault(x["symbol"], name)
        start += MOST
        if start >= page["total"] or not page["quotes"]:
            return [{"symbol": s, "name": n} for s, n in out.items()]


def candidates(c: Currency, symbols: list[str], done: Callable[[int], None]) -> list[Candidate]:
    """Figures and 2 years of prices. Without those that Yahoo doesn't know, or that are in another currency: London also lists
    foreign shares, and a basket in pounds can't hold those. `done` hears how many are ready."""
    table = logs.call(
        "Yahoo",
        f"2 years of prices of {len(symbols)} stocks",
        lambda: yfinance.download(symbols, period="2y", auto_adjust=True, progress=False, threads=THREADS),
        lambda x: f"{len(x)} days",
    )
    ready = 0

    def one(symbol: str) -> Candidate | None:
        nonlocal ready
        try:
            found = figures(symbol)
        except Exception as e:  # the library raises many kinds; one stock must not lose the others
            log.info("no figures for %s: %r", symbol, e)
            return None
        finally:
            ready += 1
            done(ready)
        if found["currency"] != c.code:
            return None
        return Candidate(symbol, found, *history(table, symbol, c.code == "GBP"), c.min_turnover)

    with ThreadPoolExecutor(THREADS) as pool:
        return [x for x in pool.map(one, symbols) if x]


def rate(of: str, to: str) -> float:
    """What one unit of a currency is worth in another, at the last close."""
    if of == to:
        return 1.0
    pair = f"{of}{to}=X"
    table = logs.call(
        "Yahoo",
        f"exchange rate {of} to {to}",
        lambda: yfinance.download([pair], period="7d", progress=False),
        lambda x: f"{len(x)} days",
    )
    closes = [float(x) for x in table["Close"][pair] if math.isfinite(x) and x > 0]
    if not closes:
        raise RuntimeError(f"There is no exchange rate from {of} to {to}")
    return closes[-1]


def index_closes(symbols: list[str]) -> dict[str, dict[date, float]]:
    """Of indexes, stocks or funds, each in its own currency. Only for how much they move."""
    if not symbols:
        return {}
    table = logs.call(
        "Yahoo",
        f"a year of prices of {', '.join(symbols)}",
        lambda: yfinance.download(symbols, period="1y", auto_adjust=True, progress=False, threads=THREADS),
        lambda x: f"{len(x)} days",
    )
    return {s: history(table, s, False)[0] for s in symbols}


def history(table: Any, symbol: str, pence: bool) -> tuple[dict[date, float], float | None]:
    """The closes, adjusted for splits and dividends, and the money traded on a usual day of the last 60."""
    if symbol not in table["Close"]:
        return {}, None
    closes, traded = {}, []
    for at, close, volume in zip(table.index, table["Close"][symbol], table["Volume"][symbol], strict=True):
        if math.isfinite(close) and close > 0:
            closes[at.date()] = float(close)
            traded.append(float(close) * (volume if math.isfinite(volume) else 0) / (100 if pence else 1))
    return closes, median(traded[-60:]) if traded else None


def figures(symbol: str) -> dict[str, Any]:
    return read(symbol, yfinance.Ticker(symbol).info)


def read(symbol: str, info: dict[str, Any]) -> dict[str, Any]:
    """Yahoo's answer under our names. None is unknown. Growth here is of the last quarter on the same one a year before."""
    if not info.get("currency"):
        raise Refused(f"Yahoo doesn't know {symbol}")
    pence = info["currency"] == "GBp"

    def number(key: str, times: float = 1) -> float | None:
        x = info.get(key)
        return (
            round(x * times, 4)
            if isinstance(x, int | float) and not isinstance(x, bool) and math.isfinite(x)
            else None
        )

    price = 0.01 if pence else 1
    currency = "GBP" if pence else info["currency"]
    # accounts in another currency than the price: Yahoo divides one by the other without converting
    same = info.get("financialCurrency") in (None, currency)
    free_cash, cap = number("freeCashflow"), number("marketCap")
    results = info.get("earningsTimestampStart")
    return {
        "symbol": symbol,
        "name": info.get("longName") or info.get("shortName"),
        "sector": info.get("sector"),
        "industry": info.get("industry"),
        "business": info.get("longBusinessSummary"),
        "currency": currency,
        "price": number("currentPrice", price),
        "market_cap": number("marketCap"),
        "pe": number("trailingPE"),
        "forward_pe": number("forwardPE"),
        "earnings_per_share": number("trailingEps", price),
        "pb": number("priceToBook") if same else None,
        "ev_to_ebitda": number("enterpriseToEbitda") if same else None,
        "cash_yield": round(free_cash / cap * 100, 4) if same and free_cash is not None and cap else None,
        "debt_to_equity": number("debtToEquity"),
        "current_ratio": number("currentRatio"),
        "roe": number("returnOnEquity", 100),
        "net_margin": number("profitMargins", 100),
        "operating_margin": number("operatingMargins", 100),
        "sales_growth_quarter": number("revenueGrowth", 100),
        "profit_growth_quarter": number("earningsGrowth", 100),
        "dividend_yield": number("dividendYield"),
        "change_52w": number("fiftyTwoWeekChangePercent"),
        "high_52w": number("fiftyTwoWeekHigh", price),
        "low_52w": number("fiftyTwoWeekLow", price),
        "average_200d": number("twoHundredDayAverage", price),
        "daily_volume": number("averageVolume"),
        "results_expected": str(datetime.fromtimestamp(results, UTC).date()) if results else None,
    }
