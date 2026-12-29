"""Real Node, no network: the scripts here answer from themselves, and Yahoo's answer is a saved one."""

import json
from datetime import date

import pytest

from baskets.technical import scripts
from baskets.technical.config import currencies, index_symbol, stock_script, templates, yahoo_symbol
from baskets.technical.scripts import Answer, ScriptError

FROM, TO = date(2024, 6, 7), date(2024, 6, 12)


def run(script: str, currency: str = "USD") -> Answer:
    return scripts.run(script, FROM, TO, currency)


def test_prices_for_a_period() -> None:
    a = run(
        "exports.getPrices = async (from, to) => ({name: 'A', currency: 'USD', prices: {[from]: 1.5, [to]: 2, '2020-01-01': 9}, splits: {[to]: 2}})"
    )
    assert a == Answer({FROM: 1.5, TO: 2}, {TO: 2}, "A", "USD")


def test_a_script_as_in_wealth_atlas_gives_the_price_of_today() -> None:
    assert run("exports.getValue = async function () { console.log('hello'); return 12.5; };").prices == {
        TO: 12.5
    }


@pytest.mark.parametrize(
    ("script", "why"),
    [
        ("exports.getValue = async () => { throw new Error('source is down') }", "source is down"),
        ("const x = ", "Unexpected"),
        ("const x = 1", "must set exports.getPrices"),
        ("exports.getValue = async () => null", "not a number above 0"),
        ("exports.getValue = async () => 0", "not a number above 0"),
        ("exports.getValue = async () => '12'", "not a number above 0"),
        ("exports.getPrices = async () => ({prices: {}})", "no price from"),
        ("exports.getPrices = async () => ({prices: {'12/06/2024': 1}})", "not a day"),
        ("exports.getPrices = async () => 5", "must return an object"),
        ("exports.getPrices = async () => ({currency: 'EUR', prices: {'2024-06-07': 1}})", "in EUR"),
        ("exports.getValue = async () => process.exit(1)", "without an answer"),
    ],
)
def test_a_broken_script_never_gives_a_price(script: str, why: str) -> None:
    with pytest.raises(ScriptError, match=why):
        run(script)


def test_a_script_has_no_files_programs_or_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SECRET", "x")
    for code in (
        "process.getBuiltinModule('fs').readFileSync('/etc/hosts')",
        "process.getBuiltinModule('child_process').execSync('ls')",
    ):
        with pytest.raises(ScriptError, match="[Aa]ccess to this API has been restricted"):
            run(f"exports.getValue = async () => {{ {code}; return 1 }}")
    assert run("exports.getValue = async () => process.env.SECRET ? 1 : 2").prices == {TO: 2}


def test_a_script_that_hangs_is_stopped(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(scripts, "TIMEOUT_S", 0.5)
    with pytest.raises(ScriptError, match="did not finish"):
        run("exports.getValue = async () => { while (true); }")


def yahoo(
    currency: str, code: str = "USD", closes: tuple[float | None, ...] = (120.888, 121.79, None)
) -> Answer:
    """The template on Yahoo's answer for NVDA's 10-for-1 split of 10 June 2024: the closes before it are already divided by 10."""
    seconds = [1717767000, 1718026200, 1718112600]  # 09:30 in New York on 7, 10 and 11 June
    result = {
        "meta": {"currency": currency, "longName": "NVIDIA", "exchangeTimezoneName": "America/New_York"},
        "timestamp": seconds,
        "indicators": {"quote": [{"close": closes}]},
        "events": {"splits": {"1718026200": {"date": 1718026200, "numerator": 10, "denominator": 1}}},
    }
    answer = json.dumps({"chart": {"result": [result]}})
    fake = f"const fetch = async () => ({{ ok: true, status: 200, json: async () => ({answer}) }});\n"
    return run(fake + currencies()[code].script("yahoo", "NVDA"), code)


def test_yahoos_closes_are_turned_back_into_prices_as_traded() -> None:
    a = yahoo("USD")
    assert a.prices == {date(2024, 6, 7): pytest.approx(1208.88), date(2024, 6, 10): 121.79}
    assert a.splits == {date(2024, 6, 10): 10}


def test_london_is_quoted_in_pence() -> None:
    assert yahoo("GBp", "GBP").prices[date(2024, 6, 10)] == pytest.approx(1.2179)


def test_nses_file_of_the_day_before_is_not_a_price() -> None:
    rows = "SYMBOL, SERIES, DATE1, CLOSE_PRICE\\nTCS, EQ, 07-Jun-2024, 3893.95\\nTCS, BL, 07-Jun-2024, 1"
    fake = f"const fetch = async () => ({{ ok: true, status: 200, text: async () => '{rows}' }});\n"
    a = run(fake + currencies()["INR"].script("nse", "TCS"), "INR")
    assert a.prices == {date(2024, 6, 7): 3893.95}  # every day got the same file


def test_symbols_in_the_templates() -> None:
    inr, usd, gbp = (currencies()[c] for c in ("INR", "USD", "GBP"))
    assert [inr.yahoo_symbol(x) for x in (" reliance", "RELIANCE.NS", "ABC.BO", "M&M")] == [
        "RELIANCE.NS",
        "RELIANCE.NS",
        "ABC.BO",
        "M&M.NS",
    ]
    assert usd.yahoo_symbol("brk.b") == "BRK-B"
    assert [gbp.yahoo_symbol(x) for x in ("VOD", "BP.", "BT.A", "VOD.L")] == [
        "VOD.L",
        "BP.L",
        "BT-A.L",
        "VOD.L",
    ]
    assert "const SYMBOL = 'RELIANCE';" in inr.script("nse", "reliance")
    assert "SYMBOL = 'X;ALERT(1)//.NS'" in inr.script("yahoo", "x';alert(1)//")
    assert set(templates()) == {"yahoo", "nse", "value"}


def converted(own: str, to: str, rates: dict[str, float | None], price: float = 200) -> dict[date, float]:
    """A price of 200 on Friday 5 and Monday 8 June 2026, with these rates of the pair that Yahoo is asked for."""

    def result(currency: str, days: dict[str, float | None]) -> str:
        noon = "Date.parse('{}T12:00:00Z') / 1000"
        at = ", ".join(noon.format(d) for d in days)
        meta = json.dumps({"currency": currency, "exchangeTimezoneName": "Europe/London"})
        quote = json.dumps([{"close": list(days.values())}])
        return f"{{ meta: {meta}, timestamp: [{at}], indicators: {{ quote: {quote} }} }}"

    prices, fx = result(own, {"2026-06-05": price, "2026-06-08": price}), result("", rates)
    fake = f"""const asked = [];
    const fetch = async url => {{
      const fx = url.match(/([A-Z]{{6}})=X/);
      if (fx && fx[1] !== '{"".join(sorted((own, to), key=["GBP", "EUR", "USD", "INR"].index))}') throw new Error(fx[1]);
      return {{ ok: true, status: 200, json: async () => ({{ chart: {{ result: [fx ? {fx} : {prices}] }} }}) }};
    }};
    """
    home = currencies()[to]
    symbol = {"USD": "X.US", "EUR": "X.DE", "GBP": "X.L"}[own]
    since, until = date(2026, 6, 1), date(2026, 6, 30)
    answer = scripts.run(fake + stock_script(home, "yahoo", symbol), since, until, to)
    assert answer.currency == to
    return answer.prices


def test_a_price_of_another_market_is_converted_at_the_rate_of_its_day() -> None:
    fri, mon = date(2026, 6, 5), date(2026, 6, 8)
    assert converted("USD", "GBP", {"2026-06-05": 1.25, "2026-06-08": 1.6}) == {fri: 160, mon: 125}
    assert converted("EUR", "GBP", {"2026-06-05": 1.25, "2026-06-08": None}) == {fri: 160, mon: 160}
    assert converted("GBP", "USD", {"2026-06-05": 1.25, "2026-06-08": 1.6}) == {fri: 250, mon: 320}


def test_without_a_recent_rate_the_price_is_unknown() -> None:
    assert converted("USD", "GBP", {"2026-05-30": 1.25, "2026-06-09": 2}) == {date(2026, 6, 5): 160}
    with pytest.raises(ScriptError, match="no price"):
        converted("USD", "GBP", {"2026-06-09": 1.25})


def test_a_symbol_says_which_market_when_it_is_not_the_home_one() -> None:
    gbp, usd = currencies()["GBP"], currencies()["USD"]
    typed = ("VOD", "vod.l", "BT.A", "VOD.US", "brk.b.us", "ASME.DE", "TCS.NS")
    assert [yahoo_symbol(gbp, x) for x in typed] == [
        "VOD.L",
        "VOD.L",
        "BT-A.L",
        "VOD",
        "BRK-B",
        "ASME.DE",
        "TCS.NS",
    ]
    assert [yahoo_symbol(usd, x) for x in ("VOD", "VOD.US", "BRK.B", "VOD.L")] == [
        "VOD",
        "VOD",
        "BRK-B",
        "VOD.L",
    ]
    assert [index_symbol(gbp, x) for x in ("^gspc", "vwrp.l", "AAPL.US", "VUSA")] == [
        "^GSPC",
        "VWRP.L",
        "AAPL",
        "VUSA.L",
    ]
