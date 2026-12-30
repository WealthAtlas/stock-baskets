"""The web service behind the pages (http://127.0.0.1:8770). Each route checks the input, calls the code and returns its answer."""

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager, suppress
from dataclasses import asdict, replace
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from baskets.advisor import strategy as advice
from baskets.business import overview, upload
from baskets.business.case import BY_CLAUDE, set_by_user
from baskets.business.changes import Refused, Short
from baskets.technical import finder, logs, news, prices, scripts, settings, today, tools, watch, yahoo
from baskets.technical.config import (
    REPO,
    Currency,
    currencies,
    index_script,
    index_symbol,
    indexes,
    markets,
    own_symbol,
    place,
    stock_script,
    templates,
    yahoo_symbol,
)
from baskets.technical.stocks import Stocks
from baskets.technical.store import Asset, Store, index_key

log = logging.getLogger("baskets.server")
REFRESH_S = 30 * 60
LIMITS = ("stocks", "max_share", "max_sector", "min_cash", "part_shares")
SLOW_MS = 3000  # a read that takes longer is logged
WEALTH_ATLAS = (
    "https://wealthatlas.github.io",
    "http://localhost:3000",
)  # may read a unit price, nothing else


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class NewBasket(Body):
    name: str
    currency: str
    bio: str = ""
    markets: list[str] = []  # by their currency; none: those that the currency starts with
    # indexes, or any stocks or funds as a basket calls them; None: the currency's first
    indexes: list[str] | None = None


class Phone(Body):
    on: bool


class BasketEdit(Body):
    name: str
    bio: str
    note: str = ""
    markets: list[str] = []  # none: they stay
    indexes: list[str] | None = None  # None: they stay


class AssetEdit(Body):
    """What it is and where its price comes from."""

    name: str = ""
    script: str = ""


MOST_INDEXES = 5  # more lines than that can't be read in a chart
SYMBOL = r"^[^\s/?#%]+$"  # it is a part of addresses


class NewAsset(Body):
    symbol: str = Field(min_length=1, pattern=SYMBOL)
    name: str = ""
    script: str | None = None  # None: Yahoo's prices; "": they are uploaded


class Trade(Body):
    kind: Literal["buy", "sell"]
    day: date
    symbol: str = Field(min_length=1, pattern=SYMBOL)  # a buy may be of a stock that is not in the basket yet
    quantity: float
    price: float | None = None
    fees: float = Field(default=0, ge=0)
    total: float | None = Field(
        default=None, gt=0
    )  # what was paid or received in all, instead of price and fees
    note: str = ""
    add_capital: bool = False  # also add what the buy lacks


class Money(Body):
    kind: Literal["money_in", "money_out", "dividend", "split"]
    day: date
    amount: float = 0
    symbol: str = ""
    ratio: float = 0  # of a split: 2 for 2-for-1
    note: str = ""


class EventEdit(Body):
    day: date
    quantity: float = 0
    amount: float
    note: str = ""
    add_capital: bool = False


class Strategy(Body):
    """How a basket decides, and the limits. What is not given stays as it was."""

    text: str | None = Field(default=None, max_length=5000)
    value: int | None = Field(default=None, ge=0, le=3)  # how much each score counts
    quality: int | None = Field(default=None, ge=0, le=3)
    growth: int | None = Field(default=None, ge=0, le=3)
    trend: int | None = Field(default=None, ge=0, le=3)
    note: str = ""
    stocks: int | None = None
    max_share: float | None = None
    max_sector: float | None = None
    min_cash: float | None = None
    part_shares: bool | None = None


class CaseEdit(Body):
    """The user's own prices in the basket's currency, day and share; or `claude`: its next check may set them again."""

    claude: bool = False
    buy_at: float | None = None
    sell_below: float | None = None
    sell_above: float | None = None
    review: date | None = None
    wrong_if: str = ""
    share: float | None = None


class Upload(Body):
    text: str = Field(max_length=2_000_000)


class Problem(Body):
    at: datetime
    text: str
    detail: str = ""


class Try(Body):
    script: str
    currency: str


def make_app(store: Store, background: bool = True) -> FastAPI:
    async def keep_fresh() -> None:
        last = 0.0
        while True:
            # looks at the clock on the wall: a timer stands still while the Mac sleeps
            if abs(time.time() - last) >= REFRESH_S:
                last = time.time()
                try:
                    await asyncio.to_thread(prices.refresh, store)
                except Exception:
                    log.exception("the prices were not refreshed")
                try:
                    await asyncio.to_thread(watch.check, store)
                    # after it, as Claude takes minutes; what it finds is told at once
                    if changed := await asyncio.to_thread(
                        news.read_all, store, find_stocks.ask, datetime.now(UTC)
                    ):
                        await asyncio.to_thread(watch.check, store, None, changed)
                except Exception:
                    log.exception("the baskets were not looked at for alerts")
            await asyncio.sleep(30)

    def read_lists() -> None:
        """So that the first search doesn't wait."""
        for code in {m for b in store.baskets() for m in b["markets"]}:
            try:
                stocks.all(markets()[code])
            except Exception as e:
                log.warning("no list of stocks in %s: %r", code, e)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        tasks = [keep_fresh(), asyncio.to_thread(read_lists)] if background else []
        running = [asyncio.create_task(x) for x in tasks]
        yield
        for task in running:
            task.cancel()

    api = FastAPI(lifespan=lifespan)
    find_stocks, stocks, log_folder = finder.Finder(store), Stocks(store.home), store.home / "logs"

    @api.middleware("http")
    async def local_only(request: Request, call_next: Any) -> Any:
        # Another web page open in the browser must not read or change anything: answer only to this machine's own
        # names, and require a custom header on writes, which a page from elsewhere can't send.
        if request.headers.get("host", "").split(":")[0] not in ("127.0.0.1", "localhost"):
            return JSONResponse({"detail": "forbidden host"}, 403)
        if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get("x-baskets") != "1":
            return JSONResponse({"detail": "missing X-Baskets header"}, 403)
        if not request.url.path.startswith("/api/") or request.url.path.startswith("/api/logs"):
            return await call_next(request)
        body, start = await request.body(), time.monotonic()
        try:
            r = await call_next(request)
        except Exception:
            log_call(request, body, 500, b"", start)
            log.exception("%s failed", request.url.path)
            raise
        # the pages read again every minute: only what failed or was slow is worth a row
        slow = (time.monotonic() - start) * 1000 >= SLOW_MS
        if request.method in ("GET", "HEAD", "OPTIONS") and r.status_code < 400 and not slow:
            return r
        out = b"".join([x async for x in r.body_iterator])
        log_call(request, body, r.status_code, out, start)
        return Response(out, r.status_code, dict(r.headers))

    def log_call(request: Request, body: bytes, status: int, out: bytes, start: float) -> None:
        symbol = ""
        with suppress(ValueError, AttributeError):  # no JSON, or not an object
            symbol = json.loads(body).get("symbol") or ""
        logs.note(
            "Claude" if request.headers.get("user-agent") == tools.AGENT else "UI",
            f"{request.method} {request.url.path.removeprefix('/api/')} {symbol}".strip() + f": {status}",
            logging.ERROR if status >= 500 else logging.WARNING if status >= 400 else logging.INFO,
            (time.monotonic() - start) * 1000,
            body.decode(errors="replace") or str(request.url.query) or None,
            out.decode(errors="replace"),
        )

    @api.exception_handler(Refused)
    async def refused(_: Request, e: Refused) -> JSONResponse:
        if isinstance(e, Short):  # the page offers to add it
            return JSONResponse({"detail": str(e), "missing": round(e.missing, 2)}, 409)
        return JSONResponse({"detail": str(e)}, 400)

    def currency_of(code: str) -> Currency:
        if code not in currencies():
            raise HTTPException(400, f"Choose a currency: {', '.join(currencies())}")
        return currencies()[code]

    def find(basket_id: int) -> tuple[dict[str, Any], Currency]:
        b = store.basket(basket_id)
        if not b:
            raise HTTPException(404, "There is no such basket")
        return b, currencies()[b["currency"]]

    def head(b: dict[str, Any], c: Currency) -> dict[str, Any]:
        events, closes, fetches = store.events(b["id"]), index_prices(b), store.fetches(0)
        x = overview.summary(events, store.prices(b["id"]), closes, c.today())
        growth = x.pop("index_growth")

        def about(i: dict[str, str]) -> dict[str, Any]:
            fetch = fetches.get(index_key(i["symbol"], c.code), {"error": ""})
            return {
                **i,
                "growth": growth[i["symbol"]],
                "day": max(closes[i["symbol"]], default=None),
                "error": fetch["error"] if events else "",
            }

        return {**b, **x, "indexes": [about(i) for i in b["indexes"]], "to_do": now(b)["to_do"]}

    def now(b: dict[str, Any]) -> dict[str, Any]:
        return today.now(store, b, finder.rules_of(store, b["id"]).model_dump())

    def index_prices(b: dict[str, Any]) -> dict[str, dict[date, float]]:
        """The closes of each one that the basket is compared with, by its symbol."""
        saved = store.prices(0)
        return {i["symbol"]: saved.get(index_key(i["symbol"], b["currency"]), {}) for i in b["indexes"]}

    def known_markets(codes: list[str]) -> list[str]:
        if unknown := set(codes) - set(markets()):
            raise Refused(f"No such market: {', '.join(sorted(unknown))}. There are: {', '.join(markets())}")
        return [code for code in markets() if code in codes]

    def indexes_of(
        c: Currency, typed: list[str] | None, now: Sequence[dict[str, str]] = ()
    ) -> list[tuple[str, str]] | None:
        """Yahoo's symbols and names. Those of `now` stay as they are: the page sends them back by Yahoo's symbol."""
        if typed is None:
            return None
        there = {i["symbol"]: i["name"] for i in now}
        out: dict[str, str] = {}
        for x in typed:
            symbol, label = (x, there[x]) if x in there else index_of(c, x)
            out[symbol] = label
        if len(out) > MOST_INDEXES:
            raise Refused(f"A basket can be compared with {MOST_INDEXES} at most")
        return list(out.items())

    def index_of(c: Currency, typed: str) -> tuple[str, str]:
        """Yahoo's symbol and a name. One that is not listed is tried first: without prices there is no comparison."""
        if not typed.strip():
            raise Refused("Say what to compare with: a symbol is empty")
        symbol = index_symbol(c, typed)
        if label := indexes().get(symbol):
            return symbol, label
        try:
            script = index_script(symbol, c.code)
            answer = scripts.run(script, c.today() - timedelta(days=10), c.today(), c.code)
        except scripts.ScriptError as e:
            raise Refused(f"Can't compare with {typed}: {e}") from None
        return symbol, answer.name or symbol

    @api.get("/api/markets")
    def list_markets() -> list[dict[str, Any]]:
        """Where a basket can buy, and the indexes offered first."""
        return [
            {
                "code": m.code,
                "market": m.market,
                "indexes": [{"symbol": s, "name": label} for s, label in m.indexes.items()],
            }
            for m in markets().values()
        ]

    @api.get("/api/currencies")
    def list_currencies() -> list[dict[str, Any]]:
        out = []
        for c in currencies().values():
            symbol, name = next(iter(c.indexes.items()))
            first = {"symbol": symbol, "name": name}
            out.append({"code": c.code, "label": c.label, "markets": c.start_with, "index": first})
        return out

    @api.get("/api/templates")
    def list_templates(currency: str, symbol: str = "") -> list[dict[str, str]]:
        """Scripts to start from, with the symbol filled in. The first line of each says what it is for."""
        c = currency_of(currency)
        out = []
        for name, text in templates().items():
            if name == "nse" and c.code != "INR":
                continue
            script = stock_script(c, name, symbol) if symbol else text
            out.append({"name": name, "about": text.splitlines()[0].removeprefix("// "), "script": script})
        return sorted(out, key=lambda t: t["name"] != "yahoo")

    @api.get("/api/baskets")
    def list_baskets() -> list[dict[str, Any]]:
        return [head(b, currencies()[b["currency"]]) for b in store.baskets()]

    @api.get("/api/dashboard")
    def dashboard() -> list[dict[str, Any]]:
        """Every basket over time, against what it is compared with."""
        out = []
        for b in store.baskets():
            c = currencies()[b["currency"]]
            points = overview.chart(store.events(b["id"]), store.prices(b["id"]), index_prices(b), c.today())
            out.append({**head(b, c), "chart": points})
        return out

    @api.post("/api/baskets")
    def create(x: NewBasket) -> dict[str, int]:
        c = currency_of(x.currency)
        chosen, compared = known_markets(x.markets), indexes_of(c, x.indexes)
        return {"id": store.create(x.name, c.code, x.bio, c.today(), chosen, compared)}

    @api.get("/api/baskets/{basket_id}")
    def show(basket_id: int) -> dict[str, Any]:
        b, c = find(basket_id)
        events, known, day = store.events(basket_id), store.assets(basket_id), c.today()
        closes, compared = store.prices(basket_id), index_prices(b)
        rows, money = overview.assets(events, closes, day)
        did = {x["symbol"]: x for x in overview.contributions(events, closes, day)}
        units = overview.money_lines(events, closes, day)
        first_buy: dict[str, date] = {}
        for e in events:
            if e.kind == "buy":
                first_buy[e.symbol] = min(e.day, first_buy.get(e.symbol, e.day))
        log_rows = [
            {**asdict(e), "type": "event", "by_script": e.id < 0, **units.get(e.id, {})}
            for e in events
            if e.kind != "split" or (e.symbol in first_buy and e.day > first_buy[e.symbol])
        ]
        log_rows += [
            {
                "type": "bio",
                "id": g["id"],
                "day": date.fromisoformat(g["day"]),
                "bio": g["bio"],
                "note": g["note"],
            }
            for g in store.bios(basket_id)
        ]
        log_rows += [
            {
                **g,
                "type": "strategy",
                "day": date.fromisoformat(g["day"]),
                "strategy": advice.words(g["strategy"]),
            }
            for g in store.strategies(basket_id)
        ]
        # the newest first; on one day, as recorded: the bio, then what the money was for
        log_rows.sort(key=lambda r: (r["day"], r["type"] == "event", r["id"]), reverse=True)
        fetches, read = store.fetches(basket_id), store.news(basket_id)

        # markets close at different hours and holidays: only where all is of one market is a day behind already old
        one_market = (
            bool(compared) and set(compared) <= set(c.indexes) and all(place(c, s)[0] is c for s in known)
        )
        newest = max((d for x in compared.values() for d in x), default=date.min)
        oldest = newest if one_market else day - timedelta(days=5)

        def about(symbol: str) -> dict[str, Any]:
            """What is known of an asset beside its figures."""
            got = fetches.get(symbol, {"at": None, "error": ""})
            days = closes.get(symbol, {})
            last = max(days, default=None)
            return {
                **asdict(known[symbol]),
                "currency": place(c, symbol)[0].code,
                "price_day": last,
                "price": days[last] if last else None,
                "price_old": bool(last and last < oldest),
                "prices_at": got["at"],
                "prices_error": got["error"],
                "news": {k: read[symbol][k] for k in ("day", "error", "heard")} if symbol in read else None,
                "prices_late": bool(known[symbol].script) and late(got["at"]),
            }

        held = {r["symbol"] for r in rows}
        return {
            **head(b, c),
            "today": day,
            "now": now(b),
            "whole": find_stocks.on_the_whole(basket_id),
            "strategy": store.strategy(basket_id),
            "limits": {
                k: x for k, x in finder.rules_of(store, basket_id).model_dump().items() if k in LIMITS
            },
            "assets": [{**about(r["symbol"]), **r} for r in rows],
            "others": [{**about(s), "sold": s in did} for s in known if s not in held],
            "cash_share": money["share"],
            "allocation": overview.slices(
                [*((r["symbol"], r["value"]) for r in rows), ("Cash", money["value"])]
            ),
            "contributions": [{"name": known[s].name, **x} for s, x in did.items()],
            "jumps": overview.jumps(events, closes),
            "chart": overview.chart(events, closes, compared, day),
            "changelog": log_rows,
        }

    def late(at: str | None) -> bool:
        return not at or datetime.now(UTC) - datetime.fromisoformat(at) > timedelta(seconds=2 * REFRESH_S)

    @api.post("/api/baskets/{basket_id}")
    def change(basket_id: int, x: BasketEdit) -> dict[str, bool]:
        b, c = find(basket_id)
        compared = indexes_of(c, x.indexes, b["indexes"])
        store.change(basket_id, x.name, x.bio, x.note, c.today(), known_markets(x.markets), compared)
        if {symbol for symbol, _ in compared or ()} - {i["symbol"] for i in b["indexes"]}:
            fetch(basket_id, "")  # only the indexes
        return {"ok": True}

    @api.post("/api/baskets/{basket_id}/strategy")
    def save_strategy(basket_id: int, x: Strategy) -> dict[str, bool]:
        """The words and what counts are kept in the changelog; the limits are not."""
        b, c = find(basket_id)
        given = x.model_dump(exclude_none=True, exclude={"note"})
        how = store.strategy(basket_id) | {k: v for k, v in given.items() if k not in LIMITS}
        how["text"] = how["text"].strip()
        if not any(how[k] for k in advice.COUNTS):
            raise Refused("At least one of value, quality, growth and trend has to count")
        rules = finder.rules_of(store, basket_id).model_dump() | {k: given[k] for k in LIMITS if k in given}
        try:
            rules = finder.Rules(**rules).model_dump()
        except ValueError as e:
            raise Refused(f"A limit can't be right: {e}") from None
        store.save_rules(basket_id, rules)
        store.save_strategy(basket_id, how, x.note, c.today())
        return {"ok": True}

    @api.post("/api/baskets/{basket_id}/strategy/draft")
    def draft_strategy(basket_id: int) -> dict[str, Any]:
        """Claude's proposal from the bio. Nothing is saved."""
        b, _ = find(basket_id)
        if not b["bio"]:
            raise Refused("This basket has no bio. Write what it is after first")
        asked = advice.prompt(b["name"], b["bio"], advice.words(store.strategy(basket_id)))
        try:
            return advice.QUESTION.put(find_stocks.ask, asked)
        except RuntimeError as e:
            raise HTTPException(502, str(e)) from None

    @api.delete("/api/baskets/{basket_id}")
    def delete_basket(basket_id: int) -> dict[str, bool]:
        find(basket_id)
        store.delete_basket(basket_id)
        return {"ok": True}

    # --- assets and their prices

    @api.post("/api/scripts/try")
    def try_script(x: Try) -> dict[str, Any]:
        """Runs a script for the last days and saves nothing."""
        c = currency_of(x.currency)
        try:
            answer = scripts.run(x.script, c.today() - timedelta(days=10), c.today(), c.code)
        except scripts.ScriptError as e:
            raise HTTPException(400, str(e)) from None
        return asdict(answer)

    def stock(b: dict[str, Any], symbol: str, name: str = "", script: str | None = None) -> Asset:
        """A stock as the basket keeps it: TCS, also when TCS.NS was typed."""
        c = currencies()[b["currency"]]
        market, there = place(c, symbol)
        own = own_symbol(c, market, there)
        if script is None:
            if market.code not in b["markets"]:
                raise Refused(f"This basket doesn't buy in {market.market}. Add the market under Edit first")
            script = stock_script(c, "yahoo", own)
        return Asset(own, name or stocks.name(c, own), script=script)

    def in_basket(basket_id: int, c: Currency, symbol: str) -> str:
        """Under which symbol the basket has this stock already (TCS or TCS.NS), or ""."""
        known = list(store.assets(basket_id))
        if symbol in known:
            return symbol
        return next((s for s in known if yahoo_symbol(c, s) == yahoo_symbol(c, symbol)), "")

    @api.get("/api/stocks")
    def search_stocks(currency: str, q: str, markets: str = "") -> list[dict[str, str]]:
        """Stocks by symbol or name, for suggestions while typing: in these markets (GBP,USD), or else the currency's own."""
        c = currency_of(currency)
        found: list[dict[str, str]] = ask_yahoo(
            lambda: stocks.search(c, q, [x for x in markets.split(",") if x])
        )
        return found

    @api.post("/api/baskets/{basket_id}/assets")
    def add_asset(basket_id: int, x: NewAsset) -> dict[str, Any]:
        """The asset is saved even when its script fails; the answer says so."""
        b, c = find(basket_id)
        if there := in_basket(basket_id, c, x.symbol):
            raise Refused(f"{there} is already in this basket")
        asset = stock(b, x.symbol, x.name, x.script)
        store.add_asset(basket_id, asset, c.today())
        return {"symbol": asset.symbol, **fetch(basket_id, asset.symbol)}

    @api.post("/api/baskets/{basket_id}/assets/{symbol}")
    def change_asset(basket_id: int, symbol: str, x: AssetEdit) -> dict[str, Any]:
        find(basket_id)
        old = store.assets(basket_id).get(symbol)
        asset = Asset(symbol, x.name, old.kind if old else "Stock", x.script)
        store.change_asset(basket_id, asset)
        if old and old.script != asset.script.strip():
            return {"symbol": symbol, **fetch(basket_id, symbol)}
        return {"symbol": symbol, "prices_error": ""}

    @api.delete("/api/baskets/{basket_id}/assets/{symbol}")
    def delete_asset(basket_id: int, symbol: str) -> dict[str, bool]:
        find(basket_id)
        store.delete_asset(basket_id, symbol)
        return {"ok": True}

    @api.post("/api/baskets/{basket_id}/assets/{symbol}/case")
    def set_case(basket_id: int, symbol: str, x: CaseEdit) -> dict[str, bool]:
        """At which prices and on which day to act, and how much of the basket it should get."""
        _, c = find(basket_id)
        if symbol not in store.assets(basket_id):
            raise HTTPException(404, f"{symbol} is not in this basket")
        old = store.cases(basket_id).get(symbol)
        if x.claude:
            if old:
                store.save_cases(basket_id, {symbol: replace(old, by=BY_CLAUDE)})
            return {"ok": True}
        store.save_cases(basket_id, {symbol: set_by_user(old, c.today(), **x.model_dump(exclude={"claude"}))})
        return {"ok": True}

    @api.post("/api/baskets/{basket_id}/assets/{symbol}/check")
    def check_stock(basket_id: int, symbol: str) -> dict[str, bool]:
        """Claude looks at this one again, with today's news and price. It runs in the background."""
        find(basket_id)
        find_stocks.start_check(basket_id, symbol)
        return {"ok": True}

    @api.get("/api/baskets/{basket_id}/assets/{symbol}/company")
    def company(basket_id: int, symbol: str) -> dict[str, Any]:
        b, _ = find(basket_id)
        found: dict[str, Any] = ask_yahoo(lambda: find_stocks.company(b, symbol))
        return found

    @api.get("/api/baskets/{basket_id}/assets/{symbol}/chart")
    def stock_chart(basket_id: int, symbol: str) -> list[dict[str, Any]]:
        _, c = find(basket_id)
        return overview.stock_chart(store.events(basket_id), store.prices(basket_id), symbol, c.today())

    @api.get("/api/baskets/{basket_id}/assets/{symbol}/prices")
    def show_prices(basket_id: int, symbol: str) -> list[dict[str, Any]]:
        find(basket_id)
        return [
            {"day": d, "price": x}
            for d, x in sorted(store.prices(basket_id).get(symbol, {}).items(), reverse=True)
        ]

    @api.post("/api/baskets/{basket_id}/assets/{symbol}/prices")
    def upload_prices(basket_id: int, symbol: str, x: Upload) -> dict[str, int]:
        _, c = find(basket_id)
        found = upload.read(x.text)
        store.upload(basket_id, symbol, found, c.today())
        return {"days": len(found)}

    @api.post("/api/baskets/{basket_id}/assets/{symbol}/fetch-again")
    def fetch_again(basket_id: int, symbol: str) -> dict[str, Any]:
        """Replaces all that the script gave before, for a script that was wrong. Uploaded prices stay."""
        find(basket_id)
        return fetch(basket_id, symbol, again=True)

    def fetch(basket_id: int, symbol: str, again: bool = False) -> dict[str, Any]:
        """Now, so that the page is right at once. What the user changed is saved either way."""
        try:
            prices.refresh(store, basket_id, symbol, again)
        except Exception:
            log.exception("the prices were not refreshed")
            return {"prices_error": "The prices were not refreshed: see the log"}
        return {"prices_error": store.fetches(basket_id).get(symbol, {"error": ""})["error"]}

    # --- events

    @api.post("/api/baskets/{basket_id}/trades")
    def trade(basket_id: int, x: Trade) -> dict[str, int]:
        b, c = find(basket_id)
        today, buy = c.today(), x.kind == "buy"
        amount = x.total
        if (amount is None) == (x.price is None) or (amount is not None and x.fees):
            raise Refused("Give the price and the fees, or the total")
        if x.price is not None:
            amount = x.quantity * x.price + (x.fees if buy else -x.fees)
        assert amount is not None
        if not buy:
            i = store.record(basket_id, "sell", x.day, amount, today, x.symbol, x.quantity, x.note)
            return {"id": i}
        there = in_basket(basket_id, c, x.symbol)
        new = None if there else stock(b, x.symbol)
        symbol = new.symbol if new else there
        i = store.record_buy(basket_id, x.day, symbol, x.quantity, amount, x.note, today, x.add_capital, new)
        fetch(basket_id, symbol)
        return {"id": i}

    @api.post("/api/baskets/{basket_id}/money")
    def money(basket_id: int, x: Money) -> dict[str, int]:
        _, c = find(basket_id)
        first = not store.events(basket_id)
        of_asset, split = x.kind in ("dividend", "split"), x.kind == "split"
        i = store.record(
            basket_id,
            x.kind,
            x.day,
            0 if split else x.amount,
            c.today(),
            x.symbol if of_asset else "",
            x.ratio if split else 0,
            x.note,
        )
        if first:
            fetch(basket_id, "")  # only the indexes
        return {"id": i}

    @api.post("/api/baskets/{basket_id}/events/{event_id}")
    def edit(basket_id: int, event_id: int, x: EventEdit) -> dict[str, bool]:
        _, c = find(basket_id)
        store.edit(basket_id, event_id, x.day, x.quantity, x.amount, x.note, c.today(), x.add_capital)
        symbol = next(e.symbol for e in store.events(basket_id) if e.id == event_id)
        fetch(basket_id, symbol)  # an earlier day may need earlier prices
        return {"ok": True}

    @api.delete("/api/baskets/{basket_id}/events/{event_id}")
    def delete(basket_id: int, event_id: int) -> dict[str, bool]:
        _, c = find(basket_id)
        store.delete(basket_id, event_id, c.today())
        return {"ok": True}

    # --- finding stocks

    def ask_yahoo(what: Any) -> Any:
        try:
            return what()
        except Refused:
            raise
        except Exception as e:  # the library raises many kinds
            log.warning("Yahoo: %r", e)
            raise HTTPException(502, f"Yahoo's screener did not answer: {e}") from e

    @api.post("/api/baskets/{basket_id}/analyze")
    def analyze(basket_id: int) -> dict[str, bool]:
        """Claude checks and compares what is held and followed. It runs in the background."""
        find(basket_id)
        find_stocks.start_analysis(basket_id)
        return {"ok": True}

    @api.get("/api/baskets/{basket_id}/find")
    def show_finder(basket_id: int) -> dict[str, Any]:
        """The basket's rules, what they can be made of, how far a scan is, and the last one that finished."""
        _, c = find(basket_id)
        return {
            "rules": finder.rules_of(store, basket_id).model_dump(),
            "fields": {k: about for k, (_, about) in yahoo.FIELDS.items()},
            "sectors": yahoo.sectors(),
            "industries": sorted(x for some in yahoo.industries().values() for x in some),
            "job": show_job(basket_id),
            "scan": find_stocks.last_scan(basket_id),
            "added": [yahoo_symbol(c, s) for s in store.assets(basket_id)],
        }

    @api.get("/api/baskets/{basket_id}/job")
    def show_job(basket_id: int) -> dict[str, Any]:
        """How far Claude is with a scan or a check, or why the last one failed."""
        return find_stocks.jobs.get(basket_id, {"running": False, "step": "", "error": ""})

    @api.post("/api/baskets/{basket_id}/find/rules")
    def save_rules(basket_id: int, x: finder.Rules) -> dict[str, bool]:
        b, _ = find(basket_id)
        finder.save_rules(store, b, x)
        return {"ok": True}

    @api.post("/api/baskets/{basket_id}/find/scan")
    def scan(basket_id: int) -> dict[str, bool]:
        find(basket_id)
        find_stocks.start(basket_id)
        return {"ok": True}

    @api.post("/api/baskets/{basket_id}/find/add/{symbol}")
    def add_found(basket_id: int, symbol: str) -> dict[str, Any]:
        """Puts a stock of the last scan into the basket, ready for a buy."""
        b, c = find(basket_id)
        last = find_stocks.last_scan(basket_id) or {"stocks": []}
        x = next((x for x in last["stocks"] if x["symbol"] == symbol), None)
        if not x:
            raise HTTPException(404, f"{symbol} is not in the last scan")
        market = markets()[x["currency"]]
        own = own_symbol(c, market, symbol.removesuffix(market.suffix))
        if there := in_basket(basket_id, c, own):
            raise Refused(f"{there} is already in this basket")
        new = stock(b, own, x["name"])
        store.add_asset(basket_id, new, c.today())
        return {"symbol": new.symbol, **fetch(basket_id, new.symbol)}

    @api.get("/api/figures")
    def figures(currency: str, symbol: str) -> dict[str, Any]:
        c = currency_of(currency)
        found: dict[str, Any] = ask_yahoo(lambda: yahoo.figures(yahoo_symbol(c, symbol)))
        return found

    # --- alerts

    @api.get("/api/alerts")
    def show_alerts(limit: int = 200) -> dict[str, Any]:
        """The newest first, with what is still to do."""
        rows = []
        for b in store.baskets():
            names = {s: a.name for s, a in store.assets(b["id"]).items()}
            rows += [
                {**asdict(a), "basket": b["name"], "name": names.get(a.symbol, "")}
                for a in store.alerts(b["id"])
            ]
        rows.sort(key=lambda a: (a["at"], a["id"]), reverse=True)
        return {
            "rows": rows[:limit],
            "checked": max(store.watched().values(), default=None),
            "late": watch.late(store),
            "phone": bool(watch.topic(store)),
        }

    @api.post("/api/phone")
    def turn_phone(x: Phone) -> dict[str, bool]:
        """Messages to the phone, on with a new topic or off."""
        watch.turn(store, x.on)
        return {"ok": True}

    @api.post("/api/phone/test")
    def test_phone() -> dict[str, bool]:
        if not (to := watch.topic(store)):
            raise Refused("Alerts to the phone are off")
        try:
            watch.send(to, "Stock Baskets", "This is a test. Alerts reach this phone.")
        except httpx.HTTPError as e:
            raise HTTPException(502, f"ntfy did not take the message: {e}") from None
        return {"ok": True}

    # --- logs

    @api.get("/api/logs")
    def show_logs(
        day: date | None = None, source: str = "", problems: bool = False, q: str = "", limit: int = 500
    ) -> dict[str, Any]:
        today = datetime.now().astimezone().date()  # this Mac's day, as in the files' names
        found = logs.rows(log_folder, day or today, source, problems, q, limit)
        return {
            "days": sorted({today, *logs.days(log_folder)}, reverse=True),
            "sources": logs.SOURCES,
            **found,
        }

    @api.get("/api/logs/{day}/{at}")
    def show_log(day: date, at: int) -> dict[str, Any]:
        found = logs.row(log_folder, day, at)
        if found is None:
            raise HTTPException(404, "There is no such log row")
        return found

    @api.post("/api/logs")
    def add_logs(x: list[Problem]) -> dict[str, bool]:
        """What went wrong in the pages themselves."""
        for p in x[:200]:
            logs.note(
                "UI", p.text[:500], logging.ERROR, response=p.detail, at=p.at.astimezone(UTC).isoformat()
            )
        return {"ok": True}

    # --- settings

    @api.get("/api/settings")
    def show_settings() -> dict[str, Any]:
        now = settings.load(store)
        copies = sorted((store.home / "backups").glob("baskets-*.db"))
        return {
            "settings": now.model_dump(),
            "models": list(dict.fromkeys([*settings.MODELS, now.model])),
            "home": str(store.home),
            "topic": watch.topic(store),
            "last_copy": copies[-1].stem.removeprefix("baskets-") if copies else None,
        }

    @api.post("/api/settings")
    def save_settings(x: settings.Settings) -> dict[str, bool]:
        store.save_settings(x.model_dump())
        return {"ok": True}

    @api.post("/api/settings/try-claude")
    def try_claude() -> dict[str, Any]:
        """One short question with the saved settings: is Claude there, and signed in?"""
        began = time.monotonic()
        shape = {
            "type": "object",
            "required": ["ready"],
            "properties": {"ready": {"type": "boolean"}},
        }
        try:
            find_stocks.ask("Answer that you are ready.", "You answer a test.", shape, False)
        except RuntimeError as e:
            raise HTTPException(502, str(e)) from None
        return {"seconds": round(time.monotonic() - began)}

    @api.get("/api/baskets/{basket_id}/unit-price")
    def unit_price(basket_id: int, request: Request) -> Response:
        """For Wealth Atlas. No price is an error, so that it keeps the value it has."""
        b, c = find(basket_id)
        x = head(b, c)
        if x["unit_price"] is None or x["as_of"] is None:
            answer = JSONResponse({"detail": "No price: the basket is empty or a stock has no close"}, 503)
        else:
            answer = JSONResponse({"price": x["unit_price"], "currency": c.code, "as_of": str(x["as_of"])})
        return shared(request, answer)

    @api.options("/api/baskets/{basket_id}/unit-price")
    def may_read(basket_id: int, request: Request) -> Response:
        """Chrome asks this before a public page may call this machine."""
        return shared(request, Response(status_code=204))

    def shared(request: Request, answer: Response) -> Response:
        answer.headers["Vary"] = "Origin"
        if (origin := request.headers.get("origin")) in WEALTH_ATLAS:
            answer.headers["Access-Control-Allow-Origin"] = origin
            answer.headers["Access-Control-Allow-Private-Network"] = "true"
        return answer

    dist = REPO / "web/dist"
    if dist.exists():
        api.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @api.get("/{path:path}")
        def page(path: str) -> FileResponse:
            if path.startswith("api/"):
                raise HTTPException(404)
            f = (dist / path).resolve()  # never a file outside the pages' folder
            return FileResponse(
                f if f.is_relative_to(dist.resolve()) and f.is_file() else dist / "index.html"
            )

    return api
