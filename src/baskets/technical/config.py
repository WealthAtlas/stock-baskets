"""The currencies (configs/currencies/*.yaml), the price scripts to start from (configs/scripts/*.js), and where the data is kept."""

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
    suffix: str  # what Yahoo puts behind the exchange's symbol
    indexes: dict[str, str]  # Yahoo's symbol -> label, the first is the default
    region: str  # of Yahoo's screener
    exchanges: tuple[str, ...]
    min_turnover: float  # money traded on a usual day: a stock with less is not picked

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
def currencies() -> dict[str, Currency]:
    out = {}
    for f in sorted((REPO / "configs/currencies").glob("*.yaml")):
        x = yaml.safe_load(f.read_text())
        screener, code = x.pop("screener"), f.stem.upper()
        out[code] = Currency(
            code=code,
            **x,
            region=screener["region"],
            exchanges=tuple(screener["exchanges"]),
        )
    return out


@cache
def templates() -> dict[str, str]:
    return {f.stem: f.read_text() for f in sorted((REPO / "configs/scripts").glob("*.js"))}


def index_script(symbol: str) -> str:
    return templates()["yahoo"].replace("__SYMBOL__", symbol)
