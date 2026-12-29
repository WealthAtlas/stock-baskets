# Architecture

Phase 1 is built; alerts and everything about Claude are still a design. When code and this file differ, the code wins and this file gets fixed.

## Approaches considered

| | For | Against |
|---|---|---|
| **New app, copying pieces (chosen by the user)** | Runs in the background, so it can alert; holds only what it needs | Some code exists twice |
| Inside Wealth Atlas | Has holdings and growth already | Runs only while open, so no alerts; the user wants these stocks kept out |
| Clone of `intraday-trading` | Everything runs on day one | Most of it is orders, live prices and same-day trading, to be deleted |

## Parts

Same split as the trading app, so that a task can be done by reading a few files.

| Part | Where | Does | May import |
|---|---|---|---|
| Business | `src/baskets/business/` | Growth, holdings, alert rules, screening | Itself, `advisor` |
| Claude's questions | `src/baskets/advisor/` | One file per question: instructions, data, shape of the answer | Itself |
| Technical | `src/baskets/technical/` | Database, Yahoo, news, Claude CLI, ntfy, web server, background job | Everything |
| UI | `web/src/` | Pages draw what the server sends. No figure is worked out in TypeScript | |

Business code gets prices, news and Claude passed in, and never imports `yfinance`, `sqlite3` or `fastapi`. A test checks this.

```mermaid
flowchart LR
    UI["web/src"] --> server
    server --> business
    watcher["watcher: background job"] --> business
    server --> store[("SQLite")]
    watcher --> store
    watcher --> yahoo["Yahoo, news"]
    watcher --> claude["Claude CLI"]
    watcher --> ntfy["ntfy: phone"]
    WA["Wealth Atlas value script"] -->|"unit price only"| server
```

## Stack

Python 3.12+ with `uv`, FastAPI, `yfinance`, SQLite from the standard library. React, TypeScript and MUI with `pnpm`, as in the trading app. One process on
`127.0.0.1:8770`, started at login by launchd. Data in `~/.local/share/stock-baskets/`, outside the repo.

SQLite rather than the trading app's JSON files: a buy and the money that pays for it must be saved together, while the background job writes too.

## Growth

The one piece of maths that everything rests on. Holdings, value and unit price are worked out from the events, never stored.

**Events:** `money_in`, `money_out`, `buy`, `sell`, `dividend`, `split`. Each has a day, and a note for the changelog. Amounts are in the basket's currency, fees included.

- Value = cash + each holding at its close. Unit price = value / units.
- The first money buys units at 100. Later money buys, and withdrawn money sells, at that day's unit price *before* the event.
- Buying, selling and dividends move money between cash and stocks. They never change the number of units.
- **A buy that costs more than the cash in the basket adds the difference as `money_in`**, in the same save: the user only records the buy.
- Money from a sale stays in the basket as cash until it is used or withdrawn.
- **Splits:** Yahoo's past closes are already divided by later splits, but quantities typed in at the time are not. So the value on a day uses
  `quantity held that day x every split ratio after that day x close`. The app finds splits itself. They are saved with the closes, from the same answer
  of Yahoo, once per stock and date, and put among a basket's events when these are read. So closes and splits can't disagree.
- **The order within a day:** splits, then money in, then the rest as recorded.
- **No close for a day** (holiday, gap): use the last one before it, and say how old it is. No close at all: the value is unknown, not 0.
- **Money that came in or went out while the value was unknown** makes the units and the unit price unknown from then on, until the missing close arrives.
- **Units move at the day's close**, so the units of today's money can change until the market has closed. The page says so.
- Correcting a mistake: an event can be edited or deleted by the user, and everything is worked out again. The `money_in` that a buy added by itself is linked to it, and
  is corrected or deleted with it. What would make a later event impossible is refused (`business/changes.py`).

## Alerts

The watcher runs every 30 minutes while the basket's market is open and once after its close. After a gap it checks what it missed.

| Alert | When |
|---|---|
| Sell: price | The price passes the stock's sell price, below or above |
| Sell: news | Claude judges that news breaks the reason to own it or meets its sell condition |
| Review | The review date has come |
| Results soon | Results within 3 days |
| Buy | A stock on the basket's watch list reaches its buy price |

- One alert per stock and cause until the user marks it done or the cause goes away, then comes back.
- Claude is asked only about headlines not judged before.
- An alert is saved first, then sent, and sent again if ntfy failed. The app lists all of them.
- The phone message has the stock and the reason, never amounts or quantities.
- **A watcher that stopped must be noticed:** the page shows its last check, and a source failing for a day is itself an alert.

## What to copy from `../intraday-trading`

| Piece | From | Change |
|---|---|---|
| Asking Claude, locked down to web search | `src/intraday/technical/claude.py`, `advisor/model.py` | Names only |
| Logs of outside calls | `src/intraday/technical/logs.py` | Trim |
| Start at login | `ops/launchd/` | One agent, no `caffeinate`, no Android |
| Checks when Claude finishes | `ops/check.py`, `.claude/settings.json` | Without the crew group; `MONEY` becomes `business/growth.py` |
| The rule on imports | `tests/test_architecture.py` | The table above |
| Look and shared pieces | `web/src/ui.tsx`, `api.ts`, `Chart.tsx`, `makeTheme` in `App.tsx`, `docs/ui.md` | Without long/short, plan and emergency stop |

## Wealth Atlas

`GET /api/baskets/{id}/unit-price` answers `{"price": 112.4, "currency": "INR", "as_of": "2026-12-29"}`. Only that route allows other origins:
`https://wealthatlas.github.io` and `http://localhost:3000`. The Wealth Atlas asset is market-priced, with units recorded and this value script:

```js
exports.getValue = async function () {
  const r = await fetch('http://127.0.0.1:8770/api/baskets/1/unit-price');
  if (!r.ok) throw new Error('Stock Baskets has no price');
  return (await r.json()).price;
};
```

An unknown price is an error (503), so Wealth Atlas keeps the value it has. The phone can't reach the Mac's address, so the script fails there. By its code
(`AssetService.ts`, `ScriptExecutor.ts`, read on 29 December 2026) a failed script leaves the stored value alone and is not tried again for an hour, so the value
should arrive by sync. **Not tested**, neither on the phone nor from the published site, where the browser may first ask for permission to reach this computer.
