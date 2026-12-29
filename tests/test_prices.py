from datetime import date, timedelta
from pathlib import Path

import pytest

from baskets.technical import prices, scripts
from baskets.technical.config import currencies
from baskets.technical.scripts import Answer, ScriptError
from baskets.technical.store import Asset, Source, Store

D = date(2026, 3, 2)


def source(needed: date, asked_from: date | None, last: date | None) -> Source:
    return Source(1, "A", "x", "INR", needed, asked_from, last)


def test_only_missing_days_are_asked_for() -> None:
    old = D - timedelta(100)
    assert prices.ask_from(source(old, None, None)) == old
    assert prices.ask_from(source(old, old, D)) == D - prices.OVERLAP
    assert prices.ask_from(source(old - timedelta(1), old, D)) == old - timedelta(1)  # an earlier buy
    assert prices.ask_from(source(old, old, None)) == old  # nothing came the last time
    assert prices.ask_from(source(D, D, D + timedelta(2))) == D


def test_one_broken_script_does_not_stop_the_others(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    today = currencies()["INR"].today()
    asked = []

    def run(script: str, since: date, until: date, currency: str) -> Answer:
        asked.append(script)
        if script == "bad":
            raise ScriptError("source is down")
        return Answer({today: 5.0}, {})

    monkeypatch.setattr(scripts, "run", run)
    s = Store(tmp_path)
    s.create("X", "INR", "", today)
    for a in (Asset("A", script="bad"), Asset("B", script="good"), Asset("C")):
        s.add_asset(1, a, today)
    s.record(1, "money_in", today, 5, today)
    prices.refresh(s)
    assert s.prices(1) == {"B": {today: 5}} and s.fetches(1)["A"]["error"] == "source is down"
    assert s.prices(0) == {"^CRSLDX INR": {today: 5}} and len(asked) == 3  # C has no script
    asked.clear()
    prices.refresh(s, 1, "B")
    assert sorted(asked)[-1] == "good" and len(asked) == 2  # B and the index
