"""Finding a stock by name, and the list behind it. Never the network."""

import os
from pathlib import Path

import pytest

from baskets.technical import yahoo
from baskets.technical.config import Currency, currencies
from baskets.technical.stocks import Stocks, match

INR = currencies()["INR"]
ROWS = [
    {"symbol": "HDFCBANK", "name": "HDFC Bank Limited"},
    {"symbol": "TATASTEEL", "name": "Tata Steel Limited"},
    {"symbol": "TMPV", "name": "Tata Motors Passenger Vehicles Limited"},
    {"symbol": "TATA", "name": "Something Else"},
]


def found(typed: str, most: int = 9) -> list[str]:
    return [x["symbol"] for x in match(ROWS, typed, most)]


def test_the_symbol_itself_comes_first_then_the_largest() -> None:
    assert found("tata") == ["TATA", "TATASTEEL", "TMPV"]
    assert found("motors tata") == ["TMPV"] and found("bank") == ["HDFCBANK"]
    assert found(" ") == [] and found("zzz") == [] and found("tata", 1) == ["TATA"]


def test_an_old_list_is_better_than_none(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(yahoo, "everything", lambda _: [{"symbol": "TCS.NS", "name": "TCS Limited"}])
    assert Stocks(tmp_path).search(INR, "tcs.ns") == [
        {"symbol": "TCS", "name": "TCS Limited", "currency": "INR", "market": "India, NSE"}
    ]
    os.utime(tmp_path / "stocks/INR.json", (0, 0))

    def down(_: object) -> None:
        raise OSError("no network")

    monkeypatch.setattr(yahoo, "everything", down)
    assert Stocks(tmp_path).search(INR, "tcs")[0]["symbol"] == "TCS"
    with pytest.raises(OSError):
        Stocks(tmp_path / "new").search(INR, "tcs")


def test_a_basket_in_pounds_finds_stocks_of_all_its_markets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lists = {
        "GBP": [{"symbol": "VOD.L", "name": "Vodafone Group"}],
        "USD": [{"symbol": "VOD", "name": "Vodafone Group"}, {"symbol": "ASML", "name": "ASML Holding"}],
        "EUR": [{"symbol": "ASME.DE", "name": "ASML Holding"}],
    }

    def everything(c: Currency) -> list[dict[str, str]]:
        if c.code not in lists:
            raise OSError("no network")
        return lists[c.code]

    monkeypatch.setattr(yahoo, "everything", everything)
    stocks, gbp = Stocks(tmp_path), currencies()["GBP"]

    def found(typed: str, *codes: str) -> list[str]:
        return [x["symbol"] for x in stocks.search(gbp, typed, codes)]

    assert found("vod", "GBP", "USD", "EUR") == ["VOD", "VOD.US"] and found("vod") == ["VOD"]
    assert found("asml", "GBP", "USD", "EUR") == ["ASML.US", "ASME.DE"]
    assert found("asme.de", "GBP", "EUR") == ["ASME.DE"] and found("asme.de", "GBP", "USD") == []
    assert found("vod", "GBP", "INR") == ["VOD"]  # one list that is out of reach doesn't lose the others
    assert stocks.name(gbp, "ASME.DE") == "ASML Holding"
