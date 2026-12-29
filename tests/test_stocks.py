"""Finding a stock by name, and the list behind it. Never the network."""

import os
from pathlib import Path

import pytest

from baskets.technical import yahoo
from baskets.technical.config import currencies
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
    assert Stocks(tmp_path).search(INR, "tcs.ns") == [{"symbol": "TCS", "name": "TCS Limited"}]
    os.utime(tmp_path / "stocks/INR.json", (0, 0))

    def down(_: object) -> None:
        raise OSError("no network")

    monkeypatch.setattr(yahoo, "everything", down)
    assert Stocks(tmp_path).search(INR, "tcs")[0]["symbol"] == "TCS"
    with pytest.raises(OSError):
        Stocks(tmp_path / "new").search(INR, "tcs")
