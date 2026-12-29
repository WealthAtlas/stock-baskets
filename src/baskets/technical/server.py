"""The web service behind the pages (http://127.0.0.1:8770). Each route checks the input, calls the code and returns its answer."""

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import UTC, date, datetime
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from baskets.business import overview
from baskets.business.changes import Refused
from baskets.business.growth import Event
from baskets.technical import prices, yahoo
from baskets.technical.config import REPO, Country, countries
from baskets.technical.store import Stock, Store

log = logging.getLogger("baskets.server")
REFRESH_S = 30 * 60
WEALTH_ATLAS = (
    "https://wealthatlas.github.io",
    "http://localhost:3000",
)  # may read a unit price, nothing else


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class NewBasket(Body):
    name: str
    country: str
    goal: str = ""


class BasketEdit(Body):
    name: str
    goal: str
    note: str = ""


class Plan(Body):
    """Why to own a stock and what would make the user sell it."""

    reason: str = ""
    sell_condition: str = ""
    sell_below: float | None = Field(default=None, gt=0)
    sell_above: float | None = Field(default=None, gt=0)
    review_date: date | None = None


class Trade(Body):
    kind: Literal["buy", "sell"]
    day: date
    symbol: str = Field(min_length=1)
    quantity: float
    price: float
    fees: float = Field(default=0, ge=0)
    note: str = ""
    plan: Plan | None = None  # for a stock that is new in the basket


class Money(Body):
    kind: Literal["money_in", "money_out", "dividend"]
    day: date
    amount: float
    symbol: str = ""
    note: str = ""


class EventEdit(Body):
    day: date
    quantity: float = 0
    amount: float
    note: str = ""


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
            await asyncio.sleep(30)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        task = asyncio.create_task(keep_fresh()) if background else None
        yield
        if task:
            task.cancel()

    api = FastAPI(lifespan=lifespan)

    @api.middleware("http")
    async def local_only(request: Request, call_next: Any) -> Any:
        # Another web page open in the browser must not read or change anything: answer only to this machine's own
        # names, and require a custom header on writes, which a page from elsewhere can't send.
        if request.headers.get("host", "").split(":")[0] not in ("127.0.0.1", "localhost"):
            return JSONResponse({"detail": "forbidden host"}, 403)
        if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get("x-baskets") != "1":
            return JSONResponse({"detail": "missing X-Baskets header"}, 403)
        return await call_next(request)

    @api.exception_handler(Refused)
    async def refused(_: Request, e: Refused) -> JSONResponse:
        return JSONResponse({"detail": str(e)}, 400)

    def find(basket_id: int) -> tuple[dict[str, Any], Country]:
        b = store.basket(basket_id)
        if not b:
            raise HTTPException(404, "There is no such basket")
        return b, countries()[b["country"]]

    def closes_of(events: list[Event], c: Country) -> tuple[dict[str, dict[date, float]], dict[date, float]]:
        """The closes of the basket's stocks, and of the index."""
        first: dict[str, date] = {}
        for e in events:
            if e.kind == "buy":
                first[e.symbol] = min(e.day, first.get(e.symbol, e.day))
        index = store.closes({c.index: min(e.day for e in events)}) if events else {}
        return store.closes(first), index.get(c.index, {})

    def head(b: dict[str, Any], c: Country) -> dict[str, Any]:
        events = store.events(b["id"])
        closes, index = closes_of(events, c)
        about = {"country_label": c.label, "currency": c.currency, "index_label": c.index_label}
        return {**b, **about, **overview.summary(events, closes, index, c.today())}

    @api.get("/api/countries")
    def list_countries() -> list[dict[str, Any]]:
        return [
            {"code": c.code, "label": c.label, "currency": c.currency, "today": c.today()}
            for c in countries().values()
        ]

    @api.get("/api/baskets")
    def list_baskets() -> list[dict[str, Any]]:
        return [head(b, countries()[b["country"]]) for b in store.baskets()]

    @api.post("/api/baskets")
    def create(x: NewBasket) -> dict[str, int]:
        if x.country not in countries():
            raise HTTPException(400, "Choose a country")
        return {"id": store.create(x.name, x.country, x.goal, countries()[x.country].today())}

    @api.get("/api/baskets/{basket_id}")
    def show(basket_id: int) -> dict[str, Any]:
        b, c = find(basket_id)
        events, plans, today = store.events(basket_id), store.stocks(basket_id), c.today()
        closes, index = closes_of(events, c)
        rows, money = overview.stocks(events, closes, today)
        units = overview.money_lines(events, closes, today)
        log_rows = [{**asdict(e), "type": "event", **units.get(e.id, {})} for e in events]
        goals = store.goals(basket_id)
        log_rows += [
            {
                "type": "goal",
                "id": g["id"],
                "day": date.fromisoformat(g["day"]),
                "goal": g["goal"],
                "note": g["note"],
            }
            for g in goals
        ]
        # the newest first; on one day, as recorded: goals, then what the money was for
        log_rows.sort(key=lambda r: (r["day"], r["type"] == "event", r["id"]), reverse=True)
        at = store.fetched()
        fetched = [at.get(s) for s in [c.index, *(r["symbol"] for r in rows)]] if events else []
        return {
            **head(b, c),
            "today": today,
            "stocks": [{**asdict(plans.get(r["symbol"], Stock(r["symbol"]))), **r} for r in rows],
            "known": [{"symbol": s.symbol, "name": s.name} for s in plans.values()],
            "cash": money,
            "chart": overview.chart(events, closes, index, today),
            "changelog": log_rows,
            "index_day": max(index, default=None),
            "prices_at": min((x for x in fetched if x), default=None),
            "prices_late": any(
                not x or (datetime.now(UTC) - datetime.fromisoformat(x)).total_seconds() > 2 * REFRESH_S
                for x in fetched
            ),
        }

    @api.post("/api/baskets/{basket_id}")
    def change(basket_id: int, x: BasketEdit) -> dict[str, bool]:
        _, c = find(basket_id)
        store.change(basket_id, x.name, x.goal, x.note, c.today())
        return {"ok": True}

    def ask(typed: str, c: Country) -> yahoo.Company:
        try:
            found = yahoo.lookup(c.symbol(typed))
        except Exception as e:
            raise HTTPException(502, f"Yahoo did not answer, so the stock can't be checked: {e}") from e
        if not found:
            raise HTTPException(404, f"Yahoo doesn't know {c.symbol(typed)}")
        if found.currency != c.currency:
            raise HTTPException(
                400, f"{found.name} is priced in {found.currency}, this basket is in {c.currency}"
            )
        return found

    @api.get("/api/baskets/{basket_id}/lookup")
    def lookup(basket_id: int, symbol: str) -> dict[str, Any]:
        _, c = find(basket_id)
        plan = store.stocks(basket_id).get(c.symbol(symbol))
        return {**asdict(plan), "known": True} if plan else {**asdict(ask(symbol, c)), "known": False}

    @api.post("/api/baskets/{basket_id}/trades")
    def trade(basket_id: int, x: Trade) -> dict[str, int]:
        _, c = find(basket_id)
        symbol, today = c.symbol(x.symbol), c.today()
        gross = x.quantity * x.price
        if x.kind == "sell":
            return {
                "id": store.record(
                    basket_id, "sell", x.day, gross - x.fees, today, symbol, x.quantity, x.note
                )
            }
        stock = None
        if symbol not in store.stocks(basket_id):
            found = ask(symbol, c)
            stock = Stock(symbol, found.name, found.sector, **(x.plan or Plan()).model_dump())
        i = store.record_buy(basket_id, x.day, symbol, x.quantity, gross + x.fees, x.note, today, stock)
        fetch(symbol)
        return {"id": i}

    def fetch(symbol: str | None = None) -> None:
        """Now, so that the page is right at once. The change is saved either way."""
        try:
            prices.refresh(store, symbol)
        except Exception:
            log.exception("the prices were not refreshed")

    @api.post("/api/baskets/{basket_id}/money")
    def money(basket_id: int, x: Money) -> dict[str, int]:
        _, c = find(basket_id)
        symbol = c.symbol(x.symbol) if x.kind == "dividend" else ""
        first = not store.events(basket_id)
        i = store.record(basket_id, x.kind, x.day, x.amount, c.today(), symbol, 0, x.note)
        if first:
            fetch("")  # only the index
        return {"id": i}

    @api.post("/api/baskets/{basket_id}/events/{event_id}")
    def edit(basket_id: int, event_id: int, x: EventEdit) -> dict[str, bool]:
        _, c = find(basket_id)
        store.edit(basket_id, event_id, x.day, x.quantity, x.amount, x.note, c.today())
        symbol = next(e.symbol for e in store.events(basket_id) if e.id == event_id)
        fetch(symbol)  # an earlier day may need earlier closes
        return {"ok": True}

    @api.delete("/api/baskets/{basket_id}/events/{event_id}")
    def delete(basket_id: int, event_id: int) -> dict[str, bool]:
        _, c = find(basket_id)
        store.delete(basket_id, event_id, c.today())
        return {"ok": True}

    @api.post("/api/baskets/{basket_id}/stocks/{symbol}")
    def plan(basket_id: int, symbol: str, x: Plan) -> dict[str, bool]:
        old = store.stocks(basket_id).get(symbol)
        if not old:
            raise HTTPException(404, f"{symbol} is not in this basket")
        store.put_stock(basket_id, Stock(symbol, old.name, old.sector, **x.model_dump()))
        return {"ok": True}

    @api.get("/api/baskets/{basket_id}/unit-price")
    def unit_price(basket_id: int, request: Request) -> Response:
        """For Wealth Atlas. No price is an error, so that it keeps the value it has."""
        b, c = find(basket_id)
        x = head(b, c)
        if x["unit_price"] is None or x["as_of"] is None:
            answer = JSONResponse({"detail": "No price: the basket is empty or a stock has no close"}, 503)
        else:
            answer = JSONResponse(
                {"price": x["unit_price"], "currency": c.currency, "as_of": str(x["as_of"])}
            )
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
