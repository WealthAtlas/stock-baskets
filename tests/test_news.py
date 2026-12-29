from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from test_watch import NOW, START, TODAY, phone, price, store  # noqa: F401

from baskets.business.case import Case, follow
from baskets.technical import news, watch
from baskets.technical.config import markets
from baskets.technical.store import Asset, Store


@pytest.fixture(autouse=True)
def always(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(news, "due", lambda *_: True)


def says(verdict: str, summary: str = "A profit warning", **more: Any) -> Any:
    out = {"news": ["Warned, 29 Dec"], "sources": [], "verdict": verdict, "summary": summary, **more}
    return lambda *_: (out, 1)


def down(*_: Any) -> Any:
    raise RuntimeError("limit reached")


def test_no_news_changes_nothing(store: Store) -> None:  # noqa: F811
    before = store.cases(1)
    assert news.read_all(store, says("nothing"), NOW) == set()
    assert store.cases(1) == before and store.news(1)["A"]["error"] == ""


def test_news_changes_the_verdict_and_never_the_prices(store: Store, phone: list[Any]) -> None:  # noqa: F811
    before = store.cases(1)["A"]
    assert news.read_all(store, says("unclear"), NOW) == {1}
    after = store.cases(1)["A"]
    assert (after.verdict, after.summary, after.heard) == ("unclear", "A profit warning", TODAY)
    assert (after.sell_below, after.share, after.review) == (before.sell_below, before.share, before.review)
    watch.check(store, changed={1})
    watch.check(store, changed={1})
    assert [x[2] for x in phone] == ["Look closer: Alpha. Claude is unsure: A profit warning"]


def test_a_new_doubt_is_told_beside_an_old_one(store: Store, phone: list[Any]) -> None:  # noqa: F811
    store.save_cases(1, {"A": Case(START, "unclear", "New rules", share=10.0, sell_below=80.0)})
    watch.check(store)
    news.read_all(store, says("unclear"), NOW)
    watch.check(store)
    assert ["New rules" in x[2] for x in phone] == [True, False]
    # the full check that the user then asks for doesn't tell the same doubt again
    heard = store.cases(1)["A"]
    assert follow(Case(TODAY, "unclear", "Still open"), heard).heard == TODAY
    assert follow(Case(TODAY, "stands"), heard).heard is None


def test_only_with_a_source_it_says_sell(store: Store, phone: list[Any]) -> None:  # noqa: F811
    news.read_all(store, says("broken"), NOW)
    watch.check(store)
    assert store.alerts(1)[-1].verdict == "look"
    news.read_all(store, says("broken", sources=["https://a.example/x"]), NOW)
    watch.check(store)
    assert store.alerts(1)[-1].verdict == "sell"


def test_prices_stay_right_after_a_split(store: Store) -> None:  # noqa: F811
    price(store, 50, {TODAY: 2.0})
    news.read_all(store, says("unclear"), NOW)
    assert store.cases(1)["A"].sell_below == 40


def test_a_case_that_changed_meanwhile_wins(store: Store) -> None:  # noqa: F811
    def slow(*_: Any) -> Any:
        store.save_cases(1, {"A": Case(TODAY, "stands", "Checked by the user")})
        return says("unclear")()

    news.read_all(store, slow, NOW)
    assert store.cases(1)["A"].summary == "Checked by the user"


def test_a_failure_is_told_after_all_tries_and_until_it_works(store: Store, phone: list[Any]) -> None:  # noqa: F811
    before = store.cases(1)
    assert [news.read_all(store, down, NOW) for _ in range(3)] == [set(), set(), {1}]
    watch.check(store)
    assert store.cases(1) == before and "could not read its news" in phone[0][2]
    assert news.read_all(store, says("nothing"), NOW) == {1}
    watch.check(store)
    assert store.alerts(1)[0].gone == TODAY and len(phone) == 1


def test_only_what_is_held_and_never_amounts(store: Store) -> None:  # noqa: F811
    store.add_asset(1, Asset("B", "Beta"), TODAY)
    asked: list[str] = []

    def ask(prompt: str, *_: Any) -> Any:
        asked.append(prompt)
        return says("nothing")()

    news.read_all(store, ask, NOW)
    assert len(asked) == 1 and asked[0].startswith("A (Alpha)") and "1000" not in asked[0]


def test_once_a_day_before_the_opening(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.undo()
    london, new_york = markets()["GBP"], markets()["USD"]

    def at(*x: int) -> datetime:
        return datetime(2026, *x, tzinfo=UTC)

    def last(day: date, error: str = "", tries: int = 1) -> dict[str, Any]:
        return {"day": day, "error": error, "tries": tries}

    tuesday = date(2026, 12, 29)
    yesterday = last(tuesday - timedelta(days=1))
    assert not news.due(london, yesterday, at(12, 29, 6, 59)) and news.due(
        london, yesterday, at(12, 29, 7, 0)
    )
    assert news.due(london, None, at(12, 29, 18, 0))  # the Mac slept until then
    assert not news.due(london, last(tuesday), at(12, 29, 18, 0))
    assert news.due(london, last(tuesday, "down", 2), at(12, 29, 8, 0))
    assert not news.due(london, last(tuesday, "down", 3), at(12, 29, 8, 0))
    assert not news.due(new_york, yesterday, at(12, 29, 13, 0)) and news.due(
        new_york, yesterday, at(12, 29, 13, 30)
    )
    assert not news.due(london, None, at(12, 27, 12, 0))  # a Sunday
