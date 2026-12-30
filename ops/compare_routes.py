"""Uses the Python app and the page's own version (web/src/local) in the same way and compares every answer: `uv run python ops/compare_routes.py`.

First everything that the pages show of a copy of the real database, brought over with export.py. Then sessions of a user at random: baskets,
trades, corrections, mistakes, scripts that fail, looks for alerts at later times. And sessions with Claude: scans, analyses, checks, news and drafts, in which the page is
closed halfway through every second one and opened again. No script runs and nothing leaves the Mac: both get the same made-up prices, companies and answers (made_up.py),
and Claude has to be asked the same. It goes when the Python code goes (docs/no-backend.md).
"""

import argparse
import json
import logging
import random
import subprocess
import tempfile
import time
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import made_up
from export import backup
from fastapi.testclient import TestClient

from baskets.technical import claude, finder, news, scripts, watch, yahoo
from baskets.technical.config import HOME, Currency, currencies, markets
from baskets.technical.server import make_app
from baskets.technical.store import Store

REPO = Path(__file__).resolve().parents[1]
ANY = random.Random()
TODAY = currencies()["GBP"].today()
NAMES = {
    "GBP": ["VOD", "BP.", "TSCO", "HSBA"],
    "INR": ["TCS", "RELIANCE", "INFY"],
    "USD": ["AAPL", "BRK.B", "MSFT"],
    "EUR": ["ASME", "SAP"],
}
world: dict[str, Any] = {}  # by script: what it says, or why it fails


def said_by(script: str, currency: str) -> Any:
    """Made up at the first run of a script, and the same from then on."""
    if script not in world:
        price, prices, splits = ANY.uniform(5, 500), {}, {}
        for back in range(150, -1, -1):
            d = TODAY - timedelta(days=back)
            price *= 1 + ANY.gauss(0, 0.02)
            if ANY.random() < 0.01:
                splits[str(d)] = 2
                price /= 2
            if d.weekday() < 5 or not back:
                prices[str(d)] = round(price, 2)
        if ANY.random() < 0.3:  # the source is late
            prices = dict(list(prices.items())[: -ANY.randint(1, 8)])
        if ANY.random() < 0.15:
            splits[str(TODAY)] = 2
        good = {"prices": prices, "splits": splits, "name": f"Name {len(world)}", "currency": currency}
        broken = [
            {"error": "source is down"},
            {"ok": {"prices": {"24/12/2026": 5}}},
            {"ok": {"prices": {str(TODAY): -1}}},
            {"ok": {"prices": {}}},
            {"ok": 5},
            {"ok": {**good, "currency": "JPY"}},
        ]
        world[script] = ANY.choice(broken) if ANY.random() < 0.12 else {"ok": good}
    return world[script]


def run(script: str, since: date, until: date, currency: str) -> scripts.Answer:
    """As scripts.run, without Node."""
    said = said_by(script, currency)
    if "error" in said:
        raise scripts.ScriptError(said["error"])
    answer = scripts.read(said["ok"], since, until)
    if answer.currency and answer.currency != currency:
        raise scripts.ScriptError(f"The prices are in {answer.currency}, and this basket is in {currency}")
    return answer


def listed(c: Currency) -> list[dict[str, str]]:
    return [{"symbol": s.replace(".", "-") + c.suffix, "name": f"{s} Company plc"} for s in NAMES[c.code]]


class App:
    """The Python app; what it was asked and said is kept."""

    def __init__(self, home: Path) -> None:
        self.store, self.done = Store(home), list[dict[str, Any]]()
        self.web = TestClient(
            make_app(self.store, background=False),
            base_url="http://127.0.0.1:8770",
            headers={"X-Baskets": "1"},
        )

    def ask(self, method: str, path: str, body: Any = None) -> Any:
        r = self.web.request(method, f"/api{path}", json=body)
        said = r.json()
        x = {"method": method, "path": path, "body": body}
        if r.status_code >= 400:
            wrong = {"refused": said["detail"], "missing": said.get("missing"), "status": r.status_code}
            self.done.append({**x, **wrong})
            return None
        self.done.append({**x, "answer": said})
        return said

    def work(self, path: str) -> None:
        """What Claude does in the background, to its end."""
        if self.ask("POST", path, {}) is None:
            return
        job = f"/baskets/{path.split('/')[2]}/job"
        while self.web.get(f"/api{job}").json()["running"]:
            time.sleep(0.002)
        self.done[-1]["work"] = self.web.get(f"/api{job}").json()

    def news(self, basket_id: int) -> None:
        """Of one basket, as the button of the page's own version does."""
        store = SimpleNamespace(
            **{
                k: getattr(self.store, k) for k in ("assets", "news", "events", "prices", "cases", "strategy")
            },
            **{k: getattr(self.store, k) for k in ("save_news", "save_cases")},
            baskets=lambda: [b for b in self.store.baskets() if b["id"] == basket_id],
        )
        news.read_all(store, made_up.ask, datetime.now(UTC))  # type: ignore[arg-type]
        watch.look(self.store, store.baskets()[0], datetime.now(UTC))
        self.done.append({"method": "POST", "path": f"/baskets/{basket_id}/news", "body": {}, "news": True})

    def look(self, now: datetime) -> None:
        """For alerts, as the app does by itself."""
        sent.clear()
        there = Currency.today
        Currency.today = lambda c: now.astimezone(ZoneInfo(c.timezone)).date()  # type: ignore[method-assign]
        try:
            watch.check(self.store, now)
        finally:
            Currency.today = there  # type: ignore[method-assign]
        self.done.append({"look": now.timestamp() * 1000, "answer": [dict(x) for x in sent]})

    def see(self) -> None:
        """Every page."""
        for path in ("/baskets", "/dashboard", "/alerts"):
            self.ask("GET", path)
        for b in self.store.baskets():
            i = b["id"]
            self.ask("GET", f"/baskets/{i}")
            for symbol in self.store.assets(i):
                self.ask("GET", f"/baskets/{i}/assets/{symbol}/chart")
                self.ask("GET", f"/baskets/{i}/assets/{symbol}/prices")


sent: list[dict[str, str]] = []


def post(_: str, json: dict[str, str], timeout: int) -> httpx.Response:
    down = "down" in json["title"]
    if not down:
        sent.append({"title": json["title"], "message": json["message"]})
    return httpx.Response(500 if down else 200, request=httpx.Request("POST", "https://ntfy.sh/"))


def a_day() -> str:
    return str(TODAY - timedelta(days=ANY.choice([-1, 0, 1, 2, 5, 20, 20, 40, 60, 90])))


def session(app: App, steps: int) -> None:
    """Mostly what makes sense, and sometimes what doesn't."""
    for path in (
        "/markets",
        "/currencies",
        "/templates?currency=INR",
        "/templates?currency=GBP&symbol=asme.de",
    ):
        app.ask("GET", path)
    for n in range(ANY.randint(1, 3)):
        new = {
            "name": ANY.choice(["Exporters", f"Basket {n}", "ntfy down", " "]),
            "currency": ANY.choice(["GBP", "GBP", "INR", "USD", "EUR", "JPY"]),
            "bio": ANY.choice(["", " Exports "]),
            "markets": ANY.choice([[], ["GBP", "USD", "EUR"], ["USD", "INR"], ["X"]]),
        }
        some = ANY.choice(
            [None, [], ["^FTSE"], ["^NDX", "^GDAXI", "VOD"], ["a", "b", "c", "d", "e", "f"], [""]]
        )
        app.ask("POST", "/baskets", new if some is None else {**new, "indexes": some})
    later = datetime.now(UTC)
    for _ in range(steps):
        ids = [b["id"] for b in app.store.baskets()] + [99] * (ANY.random() < 0.02)
        if not ids:
            app.ask("POST", "/baskets", {"name": "One", "currency": "GBP", "bio": "x"})
            continue
        i = ANY.choice(ids)
        known, events = list(app.store.assets(i)) if i != 99 else [], app.store.events(i)
        everywhere = [
            "VOD",
            "vod.l",
            "BP.",
            "TCS",
            "AAPL.US",
            "ASME.DE",
            "BRK.B",
            "TSCO",
            "TCS.NS",
            "a b",
            "MSFT.US",
        ]
        symbol = ANY.choice([*known * 4, *everywhere])
        here = f"/baskets/{i}/assets/{ANY.choice(known) if known else 'VOD'}"
        x: Any
        match ANY.choices(
            ["money", "trade", "edit", "remove", "asset", "case", "prices", "strategy", "change", "search", "script", "look", "phone", "again", "drop", "basket"],
            [10, 24, 9, 4, 5, 12, 4, 4, 4, 2, 3, 14, 2, 3, 2, 1],
        )[0]:  # fmt: skip
            case "money":
                x = {
                    "kind": ANY.choice(["money_in"] * 5 + ["money_out", "dividend", "split", "nothing"]),
                    "day": a_day(),
                    "note": ANY.choice(["", " why "]),
                }
                x |= {
                    "amount": ANY.choice([1000, "2500.50", 90, 0, -4, 20000]),
                    "symbol": symbol.upper(),
                    "ratio": ANY.choice([2, 5, 0]),
                }
                app.ask("POST", f"/baskets/{i}/money", x)
            case "trade":
                x = {
                    "kind": ANY.choice(["buy", "buy", "buy", "sell"]),
                    "day": a_day(),
                    "symbol": symbol,
                    "quantity": ANY.choice([1, 1, 3, 3, "7.5", 7.5, 2, 40, 5, 0]),
                }
                x |= ANY.choice(
                    [
                        {"price": ANY.uniform(5, 300), "fees": ANY.choice([0, 0, 9.99, 9.99, 1, -1])},
                        {"total": ANY.choice([100, 1500.25, 0])},
                        {"total": 420},
                        {"price": 60},
                        {"price": 5, "total": 6},
                    ]
                )
                held = [e.symbol for e in events if e.kind == "buy"]
                if x["kind"] == "sell" and held and ANY.random() < 0.8:  # one that can be
                    x |= {"symbol": ANY.choice(held), "quantity": ANY.choice([0.5, 1]), "day": str(TODAY)}
                app.ask("POST", f"/baskets/{i}/trades", {**x, "add_capital": ANY.random() < 0.75})
            case "edit":
                e = ANY.choice(events) if events else None
                x = {
                    "day": ANY.choice([a_day(), str(e.day) if e else a_day()]),
                    "quantity": (e.quantity if e else 1) * ANY.choice([1, 1, 2, 0.5]),
                    "note": "corrected",
                }
                x |= {
                    "amount": round((e.amount if e else 1) * ANY.choice([1, 0.5, 1.7, 3]), 2),
                    "add_capital": ANY.random() < 0.5,
                }
                app.ask("POST", f"/baskets/{i}/events/{e.id if e else 77}", x)
            case "remove":
                app.ask("DELETE", f"/baskets/{i}/events/{ANY.choice(events).id if events else 5}")
            case "asset":
                x = {"symbol": symbol, "name": ANY.choice(["", "Mine"])}
                if ANY.random() < 0.3:
                    x["script"] = ANY.choice(["", f"own {ANY.randint(1, 5)}"])
                app.ask("POST", f"/baskets/{i}/assets", x)
            case "script":
                app.ask(
                    "POST",
                    here,
                    {
                        "name": ANY.choice(["", " New "]),
                        "script": ANY.choice(["", f"own {ANY.randint(1, 5)}"]),
                    },
                )
                app.ask("POST", "/scripts/try", {"script": f"own {ANY.randint(1, 5)}", "currency": "GBP"})
            case "case":
                at = ANY.choice([5, 60, 150, 400])
                x = {
                    "buy_at": ANY.choice([None, at, 100000]),
                    "sell_below": ANY.choice([None, at * 0.8, at * 2]),
                    "sell_above": ANY.choice([None, at * 1.4]),
                }
                x |= {
                    "review": ANY.choice([None, str(TODAY), str(TODAY + timedelta(days=20))]),
                    "wrong_if": "x",
                    "share": ANY.choice([None, 5, 20, 60, 200]),
                }
                app.ask("POST", f"{here}/case", {"claude": True} if ANY.random() < 0.1 else x)
            case "prices":
                text = ANY.choice(
                    [
                        f"{a_day()}, 55.5\n{a_day()}, 60",
                        f"{a_day()},",
                        "what, is this",
                        f"{TODAY - timedelta(days=30)}, 1e3",
                    ]
                )
                app.ask("POST", f"{here}/prices", {"text": text})
            case "strategy":
                x = {
                    "text": ANY.choice(["Cheap", " Cheap ", "Good", "Fine", "x" * 5001]),
                    "value": ANY.choice([1, 0, 2, 3, 3, 4]),
                    "quality": 0,
                    "growth": ANY.choice([0, 2]),
                    "trend": 0,
                }
                x |= {
                    "stocks": ANY.choice([3, 5, 8, 12, 0]),
                    "max_share": ANY.choice([10, 20, 50, 100, 101]),
                    "min_cash": ANY.choice([0, 5, 20, 5, 100]),
                    "part_shares": ANY.random() < 0.5,
                }
                app.ask("POST", f"/baskets/{i}/strategy", {**x, "note": " n "})
            case "change":
                now = next((b["indexes"] for b in app.store.baskets() if b["id"] == i), [])
                x = {
                    "name": ANY.choice(["Other", "ntfy down", ""]),
                    "bio": ANY.choice(["a", "b"]),
                    "note": "why",
                    "markets": ANY.choice([[], ["GBP", "USD"]]),
                }
                if ANY.random() < 0.7:
                    x["indexes"] = ANY.choice(
                        [[], [y["symbol"] for y in now], ["^FTSE", "TCS.NS"], ["TSCO.L", "TSCO", "^GSPC"]]
                    )
                app.ask("POST", f"/baskets/{i}", x)
            case "search":
                q = ANY.choice(["vod", "bp.", "company", "asme.de", "t", "%20", "comp%20bp"])
                app.ask("GET", f"/stocks?currency=GBP&q={q}&markets={ANY.choice(['', 'GBP,USD,EUR', 'INR'])}")
            case "look":
                later += timedelta(hours=ANY.choice([1, 7, 30]))
                app.look(later)
            case "phone":
                app.ask("POST", "/phone", {"on": ANY.random() < 0.8})
                app.ask("POST", "/phone/test")
            case "again":
                app.ask("POST", f"{here}/fetch-again")
            case "drop":
                app.ask("DELETE", here)
            case "basket":
                app.ask("DELETE", f"/baskets/{i}")
        if ANY.random() < 0.3:
            app.see()
    app.see()


class Exact(datetime):
    """Here a scan and an analysis come in the same second, and the newer one counts."""

    def isoformat(self, sep: str = "T", timespec: str = "auto") -> str:
        return super().isoformat(sep)


def with_claude(app: App, steps: int) -> None:
    """A basket or two that Claude finds stocks for."""
    for currency, where in ANY.sample(
        [("GBP", ["GBP", "USD", "EUR"]), ("INR", ["INR"]), ("USD", ["USD"]), ("GBP", ["GBP", "INR"])], 2
    ):
        x = {"name": "Exporters", "currency": currency, "markets": where, "bio": "Win export – orders"}
        app.ask("POST", "/baskets", x)
    for b in app.store.baskets():
        i, names = b["id"], NAMES[b["currency"]]
        for s in ANY.sample(names, 2):
            x = {"kind": "buy", "day": a_past_day(), "symbol": s, "quantity": 3, "price": 100}
            app.ask("POST", f"/baskets/{i}/trades", {**x, "note": "New orders", "add_capital": True})
        app.ask("POST", f"/baskets/{i}/money", {"kind": "money_in", "day": str(TODAY), "amount": 5000})
        app.ask("POST", f"/baskets/{i}/assets", {"symbol": names[-1], "name": ""})
        app.ask("POST", f"/baskets/{i}/assets", {"symbol": "GOLD", "name": "Gold", "script": ""})
    for n in range(steps):
        b = ANY.choice(app.store.baskets())
        i, known = b["id"], [*app.store.assets(b["id"]), "MADEUP"]
        scan = app.store.last_scan(i) or {"stocks": []}
        what = [
            "scan",
            "scan",
            "rules",
            "analyze",
            "check",
            "check",
            "news",
            "case",
            "draft",
            "company",
            "add",
            "buy",
            "strategy",
            "down",
        ]
        match "scan" if n < 2 else ANY.choice(what):
            case "scan":
                app.work(f"/baskets/{i}/find/scan")
            case "analyze":
                app.work(f"/baskets/{i}/analyze")
            case "check":
                app.work(f"/baskets/{i}/assets/{ANY.choice(known)}/check")
            case "news":
                app.news(i)
            case "rules":
                own = {
                    "filters": ANY.choice(
                        [
                            [],
                            [{"field": "pe", "min": None, "max": 30}],
                            [
                                {"field": "market_cap", "min": 1e9, "max": None},
                                {"field": "roe", "min": 1, "max": 90.5},
                            ],
                            [{"field": "roe", "min": None, "max": None}],
                            [{"field": "luck", "min": 1, "max": None}],
                        ]
                    ),
                    "sectors": ANY.choice([[], [yahoo.sectors()[0]], ["Shops"]]),
                    "industries": ANY.choice([[], ["Cars"], [yahoo.industries()[yahoo.sectors()[1]][0]]]),
                }
                app.ask(
                    "POST",
                    f"/baskets/{i}/find/rules",
                    ANY.choice([{"from_bio": True}, {"from_bio": False, **own}, {"from_bio": False, **own}]),
                )
            case "case":
                x = {
                    "sell_below": ANY.choice([None, 1]),
                    "review": str(TODAY + timedelta(days=20)),
                    "wrong_if": "x",
                    "share": 12,
                }
                app.ask("POST", f"/baskets/{i}/assets/{ANY.choice(known)}/case", x)
            case "draft":
                app.ask("POST", f"/baskets/{i}/strategy/draft", {})
            case "company":
                app.ask("GET", f"/baskets/{i}/assets/{ANY.choice(known)}/company")
            case "add" if scan["stocks"]:
                app.ask("POST", f"/baskets/{i}/find/add/{ANY.choice(scan['stocks'])['symbol']}")
            case "buy" if scan["stocks"]:
                own = [x["own"] for x in scan["stocks"] if x["own"]]
                x = {
                    "kind": "buy",
                    "day": str(TODAY),
                    "symbol": ANY.choice(own or ["VOD"]),
                    "quantity": 1,
                    "price": 50,
                }
                app.ask("POST", f"/baskets/{i}/trades", {**x, "add_capital": True})
            case "strategy":
                x = {
                    "text": ANY.choice(["Cheap", "Good"]),
                    "value": ANY.choice([1, 3]),
                    "quality": 1,
                    "growth": ANY.choice([0, 2]),
                }
                app.ask(
                    "POST", f"/baskets/{i}/strategy", {**x, "stocks": ANY.choice([4, 8, 12]), "note": "n"}
                )
            case "down":  # Claude is out of reach
                bio = (
                    "nothing works"
                    if ANY.random() < 0.4
                    else ANY.choice(["Win more orders", "", "Win export – orders"])
                )
                app.ask("POST", f"/baskets/{i}", {"name": "Exporters", "bio": bio, "note": "", "markets": []})
        app.ask("GET", f"/baskets/{i}/find")
        app.ask("GET", f"/baskets/{i}")
    app.see()


def a_past_day() -> str:
    return str(TODAY - timedelta(days=ANY.choice([5, 20, 40, 60, 90])))


def main() -> int:
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--home", type=Path, default=HOME, help="where the real data is; only a copy is opened")
    a.add_argument("--sessions", type=int, default=15)
    a.add_argument("--claude", type=int, default=8, help="sessions with Claude")
    a.add_argument("--steps", type=int, default=60, help="of each session")
    a.add_argument("--seed", type=int, default=1)
    a.add_argument("--web", type=Path, default=REPO / "web", help="where the TypeScript is")
    o = a.parse_args()
    ANY.seed(o.seed)
    made_up.world(ANY, NAMES)
    yahoo.yfinance, claude.ask, news.due = made_up.fake_yfinance, made_up.ask, lambda *_: True  # type: ignore[attr-defined, assignment]
    finder.datetime = Exact  # type: ignore[misc]
    logging.disable()  # what fails here is meant to
    scripts.run, yahoo.everything, watch.httpx.post = run, listed, post  # type: ignore[attr-defined]
    all_done = []
    with tempfile.TemporaryDirectory() as d:
        if (o.home / "baskets.db").exists():
            copy = Path(d) / "real"
            copy.mkdir()
            for f in o.home.glob("baskets.db*"):
                (copy / f.name).write_bytes(f.read_bytes())
            app = App(copy)
            app.see()
            all_done.append({"backup": backup(copy), "done": app.done})
        for n in range(o.sessions):
            home = Path(d) / str(n)
            home.mkdir()
            app = App(home)
            session(app, o.steps)
            # and what export.py makes of it shows the same
            whole = App(home)
            whole.see()
            all_done += [{"done": app.done}, {"backup": backup(home), "done": whole.done}]
        for n in range(o.claude):
            home = Path(d) / f"claude{n}"
            home.mkdir()
            app = App(home)
            with_claude(app, 12)
            all_done.append({"done": app.done, "closes": True})
        lists = {c: [x | {"in": c} for x in listed(m)] for c, m in markets().items()}
        file = Path(d) / "asked.json"
        said = {"sessions": all_done, "scripts": world, "lists": lists, "companies": made_up.companies}
        said |= {"screens": made_up.screens, "questions": list(made_up.questions.values())}
        file.write_text(json.dumps(said, allow_nan=False))
        return subprocess.run(["node", "compare-routes.mjs", str(file)], cwd=o.web).returncode


if __name__ == "__main__":
    raise SystemExit(main())
