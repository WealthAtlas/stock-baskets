"""On answers saved from Yahoo on 29 December 2026. Never on the network."""

from datetime import date
from io import StringIO

import pandas as pd

from baskets.technical.yahoo import company, read

NVDA = """Date,Close,Adj Close,Dividends,Stock Splits
2024-06-07 00:00:00-04:00,120.888000,120.351929,0.00,0.0
2024-06-10 00:00:00-04:00,121.790001,121.249931,0.00,10.0
2024-06-11 00:00:00-04:00,120.910004,120.383713,0.01,0.0
2024-06-12 00:00:00-04:00,,,0.00,0.0
"""


def test_closes_and_splits() -> None:
    p = read(pd.read_csv(StringIO(NVDA), index_col=0, parse_dates=True))
    assert p.splits == {date(2024, 6, 10): 10}
    # not Adj Close, which is lowered by dividends; and a day without a close is left out
    assert p.closes == {
        date(2024, 6, 7): 120.888,
        date(2024, 6, 10): 121.790001,
        date(2024, 6, 11): 120.910004,
    }


def test_a_day_is_the_exchanges_own() -> None:
    table = pd.DataFrame({"Close": [1334.35]}, index=pd.to_datetime(["2024-10-28 00:00:00+05:30"]))
    assert list(read(table).closes) == [date(2024, 10, 28)]


def test_company() -> None:
    info = {"longName": "Reliance Industries Limited", "currency": "INR", "sector": "Energy"}
    found = company("RELIANCE.NS", info)
    assert found and (found.name, found.currency, found.sector) == (
        "Reliance Industries Limited",
        "INR",
        "Energy",
    )
    assert company("NOSUCHXYZ.NS", {"trailingPegRatio": None}) is None
