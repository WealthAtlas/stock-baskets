"""The only file that knows Yahoo Finance, through the library `yfinance`. It is not an official API and can break without notice."""

import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date
from typing import Any

import yfinance


@dataclass(frozen=True)
class Company:
    symbol: str
    name: str
    currency: str
    sector: str


@dataclass(frozen=True)
class Prices:
    """Both from one answer: the closes are already divided by exactly these splits."""

    closes: dict[date, float]
    splits: dict[date, float]


def read(table: Any) -> Prices:
    """Yahoo's table, one row per day in the exchange's own time. Closes are not adjusted for dividends."""
    closes, splits = {}, {}
    for at, row in table.iterrows():
        close, ratio = float(row["Close"]), float(row.get("Stock Splits", 0) or 0)
        if math.isfinite(close) and close > 0:
            closes[at.date()] = close
        if math.isfinite(ratio) and ratio > 0:
            splits[at.date()] = ratio
    return Prices(closes, splits)


def prices(needed: dict[str, date]) -> dict[str, Prices | Exception]:
    """The closes and splits of each stock from its day on, or what went wrong. No closes at all is a failure too."""

    def one(symbol: str, since: date) -> Prices | Exception:
        try:
            table = yfinance.Ticker(symbol).history(start=str(since), auto_adjust=False, actions=True)
            found = read(table)
            return found if found.closes else LookupError(f"Yahoo has no closes for {symbol}")
        except Exception as e:  # the library raises many kinds
            return e

    with ThreadPoolExecutor(4) as pool:
        return dict(zip(needed, pool.map(one, needed, needed.values()), strict=True))


def company(symbol: str, info: dict[str, Any]) -> Company | None:
    name = info.get("longName") or info.get("shortName")
    if not name or not info.get("currency"):
        return None
    return Company(symbol, name, info["currency"], info.get("sector") or "")


def lookup(symbol: str) -> Company | None:
    """None if Yahoo doesn't know it. Raises when Yahoo can't be asked."""
    return company(symbol, yfinance.Ticker(symbol).info)
