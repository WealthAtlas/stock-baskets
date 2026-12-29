"""The currencies, each with its market (configs/currencies/*.yaml), the price scripts to start from (configs/scripts/*.js), and where the data is kept."""

import os
from dataclasses import dataclass
from datetime import date, datetime
from functools import cache
from pathlib import Path
from zoneinfo import ZoneInfo

import yaml

REPO = Path(__file__).resolve().parents[3]
HOME = Path(os.environ.get("BASKETS_HOME") or Path.home() / ".local/share/stock-baskets")


@dataclass(frozen=True)
class Currency:
    code: str
    label: str
    market: str  # where stocks in this currency trade
    timezone: str
    hours: tuple[str, str]  # it opens and closes, there
    suffix: str  # what Yahoo puts behind the exchange's symbol
    indexes: dict[str, str]  # Yahoo's symbol -> label, the first is the default
    region: str  # of Yahoo's screener
    exchanges: tuple[str, ...]
    min_turnover: float  # money traded on a usual day: a stock with less is not picked
    start_with: tuple[str, ...]  # the markets that a new basket buys in, by their currency
    only_market: bool  # no basket is kept in this currency

    @property
    def tag(self) -> str:
        """Ends the symbol of a stock in a basket of another currency: ASME.DE, VOD.US."""
        return self.suffix or f".{self.region.upper()}"

    def today(self) -> date:
        """The day at the exchange."""
        return datetime.now(ZoneInfo(self.timezone)).date()

    def yahoo_symbol(self, typed: str) -> str:
        """What Yahoo calls a stock: RELIANCE is RELIANCE.NS, BRK.B is BRK-B, BP. is BP.L."""
        s = typed.strip().upper()
        if self.suffix and s.endswith((self.suffix, ".BO")):
            return s
        return s.rstrip(".").replace(".", "-") + self.suffix

    def script(self, template: str, typed: str) -> str:
        """A template with this stock's symbol in it."""
        symbol = self.yahoo_symbol(typed) if template == "yahoo" else typed.strip().upper()
        # no quote or backslash gets into the text between quotes
        return templates()[template].replace(
            "__SYMBOL__", "".join(c for c in symbol if c not in "'\\`\n\r\u2028\u2029")
        )


@cache
def markets() -> dict[str, Currency]:
    """Every market that a basket can buy in, by its currency."""
    out = {}
    for f in sorted((REPO / "configs/currencies").glob("*.yaml")):
        x = yaml.safe_load(f.read_text())
        screener, code = x.pop("screener"), f.stem.upper()
        x["hours"] = tuple(x["hours"])
        start_with, only_market = x.pop("start_with", [code]), x.pop("only_market", False)
        out[code] = Currency(
            code=code,
            **x,
            region=screener["region"],
            exchanges=tuple(screener["exchanges"]),
            start_with=tuple(start_with),
            only_market=only_market,
        )
    return out


def currencies() -> dict[str, Currency]:
    """Those that a basket can be kept in."""
    return {code: c for code, c in markets().items() if not c.only_market}


def place(home: Currency, symbol: str) -> tuple[Currency, str]:
    """The market of a stock in a basket, and its symbol there. In a basket in pounds VOD and VOD.L are London's, VOD.US is not."""
    s = symbol.strip().upper()
    for m in markets().values():
        if m is not home and s.endswith(m.tag) and s != m.tag:
            return m, s.removesuffix(m.tag)
    return home, s.removesuffix(home.tag) or s


def own_symbol(home: Currency, market: Currency, symbol: str) -> str:
    """What a basket calls a stock: only one from another market says which."""
    return symbol if market is home else symbol + market.tag


def yahoo_symbol(home: Currency, symbol: str) -> str:
    market, there = place(home, symbol)
    return market.yahoo_symbol(there)


def stock_script(home: Currency, template: str, symbol: str) -> str:
    """A template for a stock of a basket. Yahoo's prices from another market are converted."""
    market, there = place(home, symbol)
    script = market.script(template, there)
    return script + _convert(home.code) if template == "yahoo" and market is not home else script


@cache
def templates() -> dict[str, str]:
    return {f.stem: f.read_text() for f in sorted((REPO / "configs/scripts").glob("*.js"))}


def _convert(code: str) -> str:
    return (REPO / "configs/convert.js").read_text().replace("__CURRENCY__", code)


def indexes() -> dict[str, str]:
    """All that are listed, by Yahoo's symbol."""
    return {symbol: label for m in markets().values() for symbol, label in m.indexes.items()}


def index_symbol(home: Currency, typed: str) -> str:
    """Yahoo's symbol of what a basket is compared with: an index (^GDAXI), or any stock or fund as a basket calls it."""
    s = typed.strip().upper()
    return s if s.startswith("^") or s in indexes() else yahoo_symbol(home, s)


def index_script(symbol: str, code: str) -> str:
    """Prices of an index in the currency of the basket, so that both have the same exchange rates in them."""
    clean = "".join(c for c in symbol if c not in "'\\`\n\r\u2028\u2029")
    return templates()["yahoo"].replace("__SYMBOL__", clean) + _convert(code)
