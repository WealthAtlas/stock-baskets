"""Claude's tools over MCP (`baskets mcp`, started by .mcp.json). Each one is a call to the running app, which checks everything and works
out every figure: there are no rules here. What Claude does with them is in .claude/skills/."""

import os
from collections import Counter
from typing import Any, Literal
from urllib.parse import quote

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations

APP = os.environ.get("BASKETS_URL", "http://127.0.0.1:8770")
AGENT = "baskets-mcp"  # so that the logs tell Claude from the pages
READS = ToolAnnotations(read_only_hint=True)
CHANGES = ToolAnnotations(read_only_hint=False, destructive_hint=True)

MarketCode = Literal["GBP", "USD", "EUR", "INR"]

server = MCPServer(
    "baskets",
    instructions="The user's baskets of stocks. Figures are worked out by the app: quote them, never work one out. null is unknown, never 0. "
    "Percentages are in percent. No tool places an order: a trade is recorded after the user made it at the broker.",
)


def call(method: str, path: str, body: dict[str, Any] | None = None, **params: Any) -> Any:
    try:
        r = httpx.request(
            method,
            f"{APP}/api{path}",
            json=body,
            params=params,
            headers={"X-Baskets": "1", "User-Agent": AGENT},
            timeout=180,
        )
    except httpx.ConnectError:
        raise ToolError(
            "The Stock Baskets app is not running. The user starts it with ops/launchd/install.sh, or `uv run baskets serve`"
        ) from None
    except httpx.TimeoutException:
        raise ToolError(
            "The app did not answer in time. A change may have been saved: read the basket before trying again"
        ) from None
    if r.is_success:
        return r.json()
    try:
        said = r.json()
    except ValueError:
        said = {}
    detail = said.get("detail", f"The app answered {r.status_code}")
    if "missing" in said:
        detail += f". Missing: {said['missing']}. Nothing is saved. Ask the user whether to add it as capital, then use add_capital"
    raise ToolError(str(detail))


def asset_path(basket_id: int, symbol: str) -> str:
    return f"/baskets/{basket_id}/assets/{quote(symbol, safe='')}"


# --- reading


@server.tool(annotations=READS)
def list_baskets() -> dict[str, Any]:
    """Every basket: bio, value, capital put in, cash free to invest, growth, and the growth of each of its `indexes` (what it is compared with; can be none) over the same time."""
    return {"baskets": call("GET", "/baskets")}


@server.tool(annotations=READS)
def get_basket(basket_id: int, with_chart: bool = False) -> dict[str, Any]:
    """One basket in full: assets held with cost, value, growth and share; `others` (added but not held); what each asset
    contributed (`gain` in money, `points` of the basket's growth in percent; they add up to it); price problems; the changelog; the `strategy` and `limits`.
    `now` is what to do today, worked out from today's prices: a line for each stock held or followed with
    - `verdict`: sell (the reason is gone, with a source), trim (over a limit), look (something needs the user), more, buy, wait, hold, skip; reason, quantity and amount.
    - `case`: Claude's last check, and the prices to act at (`buy_at`, `sell_below`, `sell_above`), `review` day, `wrong_if` and `share` of the basket. `by` says who set
      them, `day` when. They are in the basket's currency, under `own` in the stock's.
    `at_risk`: % of the basket lost if every held stock with a sell price fell to it; `no_sell_price` lists those without.
    `whole`: what Claude last said of all of them side by side, in a scan or an analysis; `old` after a week."""
    b = call("GET", f"/baskets/{basket_id}")
    if not with_chart:
        b.pop("chart")
    for a in b["assets"] + b["others"]:
        a.pop("script")
    return dict(b)


@server.tool(annotations=READS)
def get_prices(basket_id: int, symbol: str) -> dict[str, Any]:
    """Every saved daily price of an asset, the newest first, and its price script."""
    b = call("GET", f"/baskets/{basket_id}")
    script = next((a["script"] for a in b["assets"] + b["others"] if a["symbol"] == symbol), None)
    return {"script": script, "prices": call("GET", f"{asset_path(basket_id, symbol)}/prices")}


# --- finding stocks


@server.tool(annotations=READS)
def get_scan(basket_id: int, others: int = 15) -> dict[str, Any]:
    """How far a running scan or check is (`job`), the fields a filter can use, and the last scan:
    - `stocks`: those that Claude checked, with score (0 to 100 against comparable stocks), `opinion`, the `share` of the basket that it gives each and why.
    - `others`: the best that were not checked. `why_not`: how many were left out for each reason.
    - `comparison`: what Claude says of all of them side by side. `volatility`: of the basket, in % a year, now and after all that is to do.
    What to do now is not here but in get_basket, under `now`. No scan: `scan` is null."""
    f = call("GET", f"/baskets/{basket_id}/find")
    if s := f["scan"]:
        names = (
            "symbol",
            "own",
            "name",
            "sector",
            "score",
            "scores",
            "angles",
            "why_not",
            "opinion",
            "share",
            "share_why",
        )
        rows = [{k: x[k] for k in names} for x in s["stocks"]]
        s["stocks"] = [x for x in rows if x["opinion"]]
        rest = [x for x in rows if not x["opinion"]]
        s["others"] = rest[:others]
        s["why_not"] = dict(Counter(x["why_not"].split(":")[0] for x in rest))
    return dict(f)


@server.tool(annotations=CHANGES)
def set_strategy(
    basket_id: int,
    why: str,
    text: str | None = None,
    value: int | None = None,
    quality: int | None = None,
    growth: int | None = None,
    trend: int | None = None,
    stocks: int | None = None,
    max_share: float | None = None,
    max_sector: float | None = None,
    min_cash: float | None = None,
    part_shares: bool | None = None,
) -> dict[str, Any]:
    """How the basket decides; what isn't given stays as it was. `text` says in plain words how valuation, quality, growth, trend and news are weighed, when to
    buy, sell and trim, and how long to hold. The four numbers say how much each score counts, 0 (not) to 3 (most). `stocks` is how many the basket should
    hold; in % of the basket: `max_share` the most in one stock, `max_sector` in one sector, `min_cash` the cash to keep. `part_shares`: the broker sells parts of a share."""
    body = {k: v for k, v in locals().items() if k not in ("basket_id", "why") and v is not None}
    return dict(call("POST", f"/baskets/{basket_id}/strategy", {**body, "note": why}))


@server.tool(annotations=CHANGES)
def set_search(
    basket_id: int,
    from_bio: bool = False,
    filters: list[dict[str, Any]] | None = None,
    sectors: list[str] | None = None,
    industries: list[str] | None = None,
) -> dict[str, Any]:
    """Replaces the searches, which Claude otherwise makes from the bio and strategy, by one of the user's own, until `from_bio` is true again.
    A filter is {"field": "pe", "min": 5, "max": 25}, with min, max or both; fields, units, sectors and industries are in get_scan. A stock in one of the
    sectors or one of the industries passes."""
    own = {"filters": filters or [], "sectors": sectors or [], "industries": industries or []}
    if from_bio and any(own.values()):
        raise ToolError("Give filters, sectors and industries, or from_bio, not both")
    body: dict[str, Any] = {"from_bio": from_bio} | ({} if from_bio else own)
    return dict(call("POST", f"/baskets/{basket_id}/find/rules", body))


@server.tool(annotations=CHANGES)
def start_scan(basket_id: int) -> dict[str, Any]:
    """Searches the markets of the basket, checks the best and what is held on the web, and says how much of the basket each deserves and at which prices to act. Its picks
    are followed in the basket. It runs in the app for some minutes: see `job` in get_scan, then read `now` in get_basket."""
    return dict(call("POST", f"/baskets/{basket_id}/find/scan"))


@server.tool(annotations=CHANGES)
def analyze_basket(basket_id: int) -> dict[str, Any]:
    """Has the app's Claude check all that is held and followed with today's news and prices, and compare them. It searches for no new stocks and adds or takes out
    none. It takes some minutes: see `job` in get_scan, then read `now` and `whole` in get_basket."""
    return dict(call("POST", f"/baskets/{basket_id}/analyze"))


@server.tool(annotations=CHANGES)
def check_stock(basket_id: int, symbol: str) -> dict[str, Any]:
    """Has the app's Claude look at one stock of the basket again, with today's news and price. It takes a minute or two: see `job` in get_scan."""
    return dict(call("POST", f"{asset_path(basket_id, symbol)}/check"))


@server.tool(annotations=CHANGES)
def set_case(
    basket_id: int,
    symbol: str,
    buy_at: float | None = None,
    sell_below: float | None = None,
    sell_above: float | None = None,
    review: str | None = None,
    wrong_if: str = "",
    share: float | None = None,
    let_claude: bool = False,
) -> dict[str, Any]:
    """Sets what the user decided for one stock, in the basket's currency: all of it, so give also what stays. The app's Claude leaves it alone from then on, until
    `let_claude`."""
    body = {
        "claude": let_claude,
        "buy_at": buy_at,
        "sell_below": sell_below,
        "sell_above": sell_above,
        "review": review,
        "wrong_if": wrong_if,
        "share": share,
    }
    return dict(call("POST", f"{asset_path(basket_id, symbol)}/case", body))


@server.tool(annotations=CHANGES)
def add_pick(basket_id: int, symbol: str) -> dict[str, Any]:
    """Adds a stock of the last scan to the basket with its price script, by the scan's symbol. It buys nothing."""
    return dict(call("POST", f"/baskets/{basket_id}/find/add/{quote(symbol, safe='')}"))


@server.tool(annotations=READS)
def find_stock(basket_id: int, name: str) -> dict[str, Any]:
    """Stocks of the markets that a basket buys in, by a part of the name or symbol: the symbol to use everywhere else for this basket. One from
    another market than the home one of its currency ends with it: ASME.DE, VOD.US, VOD.L."""
    b = call("GET", f"/baskets/{basket_id}")
    return {"stocks": call("GET", "/stocks", currency=b["currency"], markets=",".join(b["markets"]), q=name)}


@server.tool(annotations=READS)
def get_figures(currency: str, symbol: str) -> dict[str, Any]:
    """Price, valuation, debt, profitability, growth and the next results date of one stock, by its symbol in a basket of
    this currency. The figures are in the currency of the stock's own market, which the answer names."""
    return dict(call("GET", "/figures", currency=currency, symbol=symbol))


# --- changing


@server.tool(annotations=CHANGES)
def create_basket(
    name: str,
    currency: str,
    bio: str,
    markets: list[MarketCode] | None = None,
    indexes: list[str] | None = None,
) -> dict[str, Any]:
    """The bio says in plain words what the basket is after, how long to hold and what to avoid. The currency (INR, USD or GBP) can't be changed
    later. `markets` is where it buys: GBP is London, USD the US, EUR Germany, INR India; prices are converted to the basket's currency. `indexes` is
    what it is compared with, up to 5: indexes (^GSPC), stocks or funds (VWRP.L, AAPL.US), [] for none. Left out, both are what the currency starts with."""
    body = {"name": name, "currency": currency, "bio": bio, "markets": markets or [], "indexes": indexes}
    return dict(call("POST", "/baskets", body))


@server.tool(annotations=CHANGES)
def edit_basket(
    basket_id: int,
    name: str,
    bio: str,
    why: str,
    markets: list[MarketCode] | None = None,
    indexes: list[str] | None = None,
) -> dict[str, Any]:
    """Replaces name and bio, and markets and indexes when given (see create_basket): `indexes` is the whole new list, [] for none. The earlier bio stays in the changelog, with why it changed. A new
    one counts from the basket's first day."""
    body = {"name": name, "bio": bio, "note": why, "markets": markets or [], "indexes": indexes}
    return dict(call("POST", f"/baskets/{basket_id}", body))


@server.tool(annotations=READS)
def price_scripts(currency: str, symbol: str) -> dict[str, Any]:
    """Price scripts to start from, with this exchange symbol filled in. A script is JavaScript that sets
    `exports.getPrices = async (from, to) => ({ prices: {'2026-12-29': 12.5}, splits: {'2026-06-01': 2}, currency, name })`, prices as traded that
    day and in the basket's currency, or `exports.getValue = async () => 12.5` for today's price only."""
    return {"scripts": call("GET", "/templates", currency=currency, symbol=symbol)}


@server.tool(annotations=CHANGES)  # it saves nothing, but it runs code
def try_script(currency: str, script: str) -> dict[str, Any]:
    """Runs a price script for the last 10 days and saves nothing."""
    return dict(call("POST", "/scripts/try", {"currency": currency, "script": script}))


@server.tool(annotations=CHANGES)
def add_asset(
    basket_id: int,
    symbol: str,
    name: str = "",
    script: str | None = None,
) -> dict[str, Any]:
    """Adds a stock without buying it, by its symbol from find_stock, and fetches its prices from Yahoo. Give a script only when Yahoo's prices are
    not right; an empty one means that the prices are uploaded. A buy adds its stock by itself."""
    body = {"symbol": symbol, "name": name, "script": script}
    return dict(call("POST", f"/baskets/{basket_id}/assets", body))


@server.tool(annotations=CHANGES)
def edit_asset(basket_id: int, symbol: str, changes: dict[str, Any]) -> dict[str, Any]:
    """Changes only the given ones of: name, script."""
    fields = ("name", "script")
    if unknown := set(changes) - set(fields):
        raise ToolError(f"Can't change {', '.join(sorted(unknown))}. There are: {', '.join(fields)}")
    b = call("GET", f"/baskets/{basket_id}")
    now = next((a for a in b["assets"] + b["others"] if a["symbol"] == symbol), None)
    if not now:
        raise ToolError(f"{symbol} is not in this basket")
    return dict(call("POST", asset_path(basket_id, symbol), {**{k: now[k] for k in fields}, **changes}))


@server.tool(annotations=CHANGES)
def remove_asset(basket_id: int, symbol: str) -> dict[str, Any]:
    """Only one that was never bought."""
    return dict(call("DELETE", asset_path(basket_id, symbol)))


@server.tool(annotations=CHANGES)
def upload_prices(basket_id: int, symbol: str, lines: str) -> dict[str, Any]:
    """Saves prices from the user, a line per day: `2026-12-29, 1234.50`. They win over the script's. A day with no price after the comma is
    taken out. Only prices that the user gave or a source showed, never an estimate."""
    return dict(call("POST", f"{asset_path(basket_id, symbol)}/prices", {"text": lines}))


@server.tool(annotations=CHANGES)
def fetch_prices_again(basket_id: int, symbol: str) -> dict[str, Any]:
    """Replaces every price that the script ever gave, for when the script was wrong. Uploaded prices stay."""
    return dict(call("POST", f"{asset_path(basket_id, symbol)}/fetch-again"))


@server.tool(annotations=CHANGES)
def record_trade(
    basket_id: int,
    kind: Literal["buy", "sell"],
    day: str,
    symbol: str,
    quantity: float,
    why: str,
    price: float | None = None,
    fees: float = 0,
    total: float | None = None,
    add_capital: bool = False,
) -> dict[str, Any]:
    """Records a trade that the user has already made at the broker. `why` is what a later review checks the asset against. Money is in the basket's currency:
    give price and fees, or for a stock from another market the `total` that the broker charged or paid, fees and exchange included. A buy is paid from the basket's cash. When that is not enough it is refused
    with the missing amount; `add_capital` adds that much capital too, only after the user agreed."""
    body = {
        "kind": kind,
        "day": day,
        "symbol": symbol,
        "quantity": quantity,
        "price": price,
        "fees": fees,
        "total": total,
        "note": why,
        "add_capital": add_capital,
    }
    return dict(call("POST", f"/baskets/{basket_id}/trades", body))


@server.tool(annotations=CHANGES)
def record_money(
    basket_id: int,
    kind: Literal["capital_added", "capital_taken_out", "dividend", "split"],
    day: str,
    amount: float = 0,
    symbol: str = "",
    ratio: float = 0,
    why: str = "",
) -> dict[str, Any]:
    """Capital in or out, a dividend (with symbol), or a split that the script missed (symbol and ratio: 2 when 1 share became 2)."""
    names = {"capital_added": "money_in", "capital_taken_out": "money_out"}
    body = {
        "kind": names.get(kind, kind),
        "day": day,
        "amount": amount,
        "symbol": symbol,
        "ratio": ratio,
        "note": why,
    }
    return dict(call("POST", f"/baskets/{basket_id}/money", body))


@server.tool(annotations=CHANGES)
def correct_entry(
    basket_id: int,
    entry_id: int,
    day: str,
    amount: float,
    quantity: float = 0,
    why: str = "",
    add_capital: bool = False,
) -> dict[str, Any]:
    """Corrects a mistake in the changelog. Give every value, also those that stay. `amount` is the total with fees; for a split `quantity` is
    the ratio."""
    body = {"day": day, "amount": amount, "quantity": quantity, "note": why, "add_capital": add_capital}
    return dict(call("POST", f"/baskets/{basket_id}/events/{entry_id}", body))


@server.tool(annotations=CHANGES)
def delete_entry(basket_id: int, entry_id: int) -> dict[str, Any]:
    """Only for what never happened. A sale is recorded as a sale, not by deleting the buy."""
    return dict(call("DELETE", f"/baskets/{basket_id}/events/{entry_id}"))
