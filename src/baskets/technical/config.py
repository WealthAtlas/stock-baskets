"""The countries (configs/countries/*.yaml) and where the data is kept."""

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
class Country:
    code: str
    label: str
    currency: str
    timezone: str
    suffix: str  # what Yahoo puts behind the exchange's symbol
    index: str
    index_label: str

    def today(self) -> date:
        """The day at the exchange."""
        return datetime.now(ZoneInfo(self.timezone)).date()

    def symbol(self, typed: str) -> str:
        """What Yahoo calls the stock that the user typed: RELIANCE is RELIANCE.NS, BRK.B is BRK-B."""
        s = typed.strip().upper()
        if self.suffix:
            return s if s.endswith((self.suffix, ".BO")) else s + self.suffix
        return s.replace(".", "-")


@cache
def countries() -> dict[str, Country]:
    out = {}
    for f in sorted((REPO / "configs/countries").glob("*.yaml")):
        x = yaml.safe_load(f.read_text())
        index = x.pop("index")
        out[f.stem] = Country(code=f.stem, **x, index=index["symbol"], index_label=index["label"])
    return out
