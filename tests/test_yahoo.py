"""On answers saved from Yahoo on 29 December 2026. Never on the network."""

from typing import Any

import pytest

from baskets.business.changes import Refused
from baskets.technical import yahoo
from baskets.technical.config import currencies

TCS: dict[str, Any] = {
    "longName": "Tata Consultancy Services Limited",
    "currency": "INR",
    "returnOnEquity": 0.45573002,
    "debtToEquity": 9.83,
    "revenueGrowth": 0.112,
    "dividendYield": 1.93,
    "fiftyTwoWeekChangePercent": -23.235184,
    "trailingPE": 17.3188,
    "currentPrice": 2470.7,
}


def test_figures_are_in_percent_and_unknown_is_none() -> None:
    x = yahoo.read("TCS.NS", TCS)
    assert (x["roe"], x["debt_to_equity"], x["sales_growth_quarter"], x["dividend_yield"]) == (
        45.573,
        9.83,
        11.2,
        1.93,
    )
    assert (x["price"], x["pe"], x["change_52w"]) == (2470.7, 17.3188, -23.2352)
    assert x["pb"] is None and x["results_expected"] is None


def test_london_is_quoted_in_pence() -> None:
    x = yahoo.read("SHEL.L", {"currency": "GBp", "currentPrice": 3894.5, "marketCap": 217866469376})
    assert (x["currency"], x["price"], x["market_cap"]) == ("GBP", 38.945, 217866469376)


def test_an_unknown_stock() -> None:
    with pytest.raises(Refused, match="doesn't know"):
        yahoo.read("NOPE.NS", {"trailingPegRatio": None})


def test_filters_become_yahoos_question() -> None:
    q = yahoo.query(
        currencies()["INR"], [{"field": "pe", "min": 5, "max": 25}], ["Industrials"], ["Auto Parts"]
    ).to_dict()
    said = str(q)
    assert (
        "'region', 'in'" in said
        and "'NSI'" in said
        and "'Industrials'" in said
        and "'Auto Parts'" in said
        and "'or'" in said.lower()
    )
    assert "'gte', 'operands': ['peratio.lasttwelvemonths', 5]" in said.lower().replace('"', "'")
    assert "'lte', 'operands': ['peratio.lasttwelvemonths', 25]" in said.lower().replace('"', "'")


def test_every_filter_is_one_that_yahoo_has() -> None:
    for c in currencies().values():
        yahoo.query(c, [{"field": f, "min": 1} for f in yahoo.FIELDS], [], [])


def test_accounts_in_another_currency_give_no_multiples() -> None:
    info = {
        "currency": "GBp",
        "currentPrice": 3894.5,
        "priceToBook": 1.5,
        "freeCashflow": 5,
        "marketCap": 100,
        "trailingEps": 430,
    }
    x = yahoo.read("SHEL.L", {**info, "financialCurrency": "USD"})
    assert (x["pb"], x["cash_yield"], x["earnings_per_share"]) == (None, None, 4.3)
    x = yahoo.read("REL.L", {**info, "financialCurrency": "GBP"})
    assert (x["pb"], x["cash_yield"]) == (1.5, 5)


@pytest.mark.parametrize(
    ("filters", "sectors", "why"),
    [
        ([{"field": "cheapness", "min": 1}], [], "No such filter"),
        ([{"field": "pe"}], [], "needs a min"),
        ([], ["Shops"], "No such sector"),
    ],
)
def test_a_wrong_filter_says_what_there_is(
    filters: list[dict[str, Any]], sectors: list[str], why: str
) -> None:
    with pytest.raises(Refused, match=why):
        yahoo.query(currencies()["USD"], filters, sectors, [])


def test_an_unknown_industry_is_refused() -> None:
    with pytest.raises(Refused, match="No such industry: Cars"):
        yahoo.query(currencies()["USD"], [], [], ["Cars"])
