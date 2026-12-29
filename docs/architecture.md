# Architecture

How the code is built. When code and this file differ, the code wins and this file gets fixed. Alerts are still a design; everything else here is built.

## The picture

```mermaid
flowchart LR
    UI["web/src"] --> server
    server --> business
    server --> store[("SQLite")]
    server --> scripts["price scripts: one Node process each"]
    server --> yahoo["Yahoo's screener"]
    server --> finder["finder: a scan"] --> business
    finder --> yahoo
    finder --> claude["Claude CLI"]
    finder -.->|"its questions"| advisor
    CC["Claude Code: skills"] --> mcp["baskets mcp: tools"] --> server
    WA["Wealth Atlas value script"] -->|"unit price only"| server
    watcher["to build: watcher"] -.-> business
    watcher -.-> ntfy["ntfy: phone"]
```

## The parts, kept apart

Decide which part a change belongs to before writing it.

| Part | Where | Does | May import |
|---|---|---|---|
| Business | `src/baskets/business/` | Growth, holdings, contributions, uploaded prices, scoring and picking stocks, the plan of a basket, alert rules | Itself, `advisor` |
| Claude's questions | `src/baskets/advisor/` | One file per question: instructions, data, shape of the answer | Itself |
| Technical | `src/baskets/technical/` | Database, price scripts, Yahoo's screener, Claude's tools, Claude CLI, web server | Everything |
| UI | `web/src/` | Pages draw what the server sends. No figure is worked out in TypeScript | |

Business code gets prices, news and Claude passed in, and never imports `yfinance`, `sqlite3` or `fastapi` (`tests/test_architecture.py`).
A route in `server.py` checks the input, calls the code and returns its answer. Only `yahoo.py` knows `yfinance`.

## Where to look

Start with the row that fits and open other files only when these point to them. The first lines of a file say what it does. A file has one
subject: a second one gets its own file and a row here.

| Task | `business/` | `technical/` |
|---|---|---|
| Growth, units, contributions, a stock over time | `growth` | |
| What the pages show: summary, charts, pies, the dashboard | `overview` | its route in `server` |
| What an event may do; correcting one | `changes` | `store` |
| Tables, saving, backups, a new version of the database | | `store` |
| Prices: when asked, running a script, a template | `upload` | `prices`, `scripts`, `configs/scripts/` |
| A scan: searches, order of the steps | `ranking` (score, shortlist, pick) | `finder`, `yahoo` |
| What to sell, trim and buy, amounts, limits, how stable a basket is | `plan` | `finder` |
| What Claude is asked | `advisor/` (one file per question) | `claude` (how it is run) |
| Stock names while typing | | `stocks` |
| A currency, its market and indexes | | `configs/currencies/`, `config` |
| A setting | | `settings` |
| Logs | | `logs`, then its routes in `server` |
| A tool for Claude Code | | `tools`, a route in `server`, `.claude/skills/` |

| Page or piece | In `web/src/` |
|---|---|
| Dashboard; list of baskets; one basket; one stock; logs; settings | `pages/Dashboard`, `Baskets`, `Basket`, `Stock`, `Logs`, `Settings` |
| The "Find stocks" tab; the changelog of a basket or a stock | `pages/Find`; `pages/Changelog` |
| Forms | `pages/dialogs`, `StockPicker` |
| Routes; sidebar; colours and type; charts; shared pieces | `App`; `Layout`; `theme`; `Chart`; `ui` |
| Server types, calls, number formats; errors in the page, sent to the logs | `api`; `log` |

## Stack

Python 3.12+ with `uv`, FastAPI, SQLite from the standard library, `yfinance` for the screener only, `mcp`. Node 25+ runs the price scripts. React, TypeScript,
MUI and MUI X Charts with `pnpm`. One process on `127.0.0.1:8770`, started at login by launchd. Data in `~/.local/share/stock-baskets/`, outside the repo.

```sh
uv run python ops/check.py          # every check, side by side, only for what changed. Runs by itself when Claude finishes
BASKETS_HOME=<empty folder> uv run baskets serve --port 8771      # a copy to develop against, never the user's own data
BASKETS_URL=http://127.0.0.1:8771 pnpm --dir web dev              # the pages on that copy, http://localhost:5173
```

`ops/check.py` also wants tests for 90% of the code that works out figures (`MONEY`), and one that fails for each deliberate break of a changed line.
`# no mutate: <why>` is only for a break that changes nothing real.

## Logs

The Logs page is how the user finds out why something happened. A change that can fail or decide something leaves a row there.

- **In business code and the finder:** `logging.getLogger("baskets.<file>")` and a plain message that names the stock. `_LOGGERS` in `logs.py` says which source it gets.
- **A call to an outside service:** wrap it in `logs.call`, which logs the request, the time taken, a short answer and a failure.
- **Routes and pages:** nothing to do. Changes, failures and slow reads are logged with their answer, and errors in the page are sent to the app.
- **Levels:** `INFO` is normal, `WARNING` failed or needs a look, `ERROR` is a bug. "Problems only" shows the last two.
- **Leave out** what repeats every minute and worked. Rows are deleted after 14 days, so no code reads them to decide anything.

## Growth

The one piece of maths that everything rests on. Holdings, value and unit price are worked out from the events, never stored.

**Events:** `money_in`, `money_out`, `buy`, `sell`, `dividend`, `split`. Each has a day, and a note for the changelog. Amounts are in the basket's currency, fees included.

- Value = cash + each holding at its close. Unit price = value / units.
- The first money buys units at 100. Later money buys, and withdrawn money sells, at that day's unit price *before* the event.
- Buying, selling and dividends move money between cash and stocks. They never change the number of units.
- **A buy that costs more than the cash that was free that day is refused** with the missing amount (409). With `add_capital` the difference is added as
  `money_in` in the same save. Cash that a later event spends is not free.
- Money from a sale stays in the basket as cash until it is used or withdrawn.
- **Splits:** prices are as traded that day, so the value is `quantity held that day x price`. Only a price from before a split, used on or after its day, is divided
  by the ratio. A script tells of splits; they are saved with its prices and put among the events when these are read. One recorded by hand within 7 days of it
  counts instead. A price that moves by 1.7 times or more without a split is shown as a warning: it is probably one that nobody recorded.
- **Contributions:** the units are constant between two moves of capital, so an asset's part of the growth is `its gain in that time / units`, added up over all of them.
  The parts add up to the growth exactly, sold assets, fees and dividends included.
- **The order within a day:** splits, then money in, then the rest as recorded.
- **Baskets are never added up**, on the dashboard either: each is judged by itself, against its own indexes (the user's choice, 29 December 2026).
- **No close for a day** (holiday, gap): use the last one before it, and say how old it is. No close at all: the value is unknown, not 0.
- **Money that came in or went out while the value was unknown** makes the units and the unit price unknown from then on, until the missing close arrives.
- **Units move at the day's close**, so the units of today's money can change until the market has closed. The page says so.
- A whole basket can be deleted by the user, with everything in it.
- Correcting a mistake: an event can be edited or deleted by the user, and everything is worked out again. The `money_in` added with a buy is linked to it, and
  shrinks or is deleted with it; it grows only when the user agrees. What would make a later event impossible is refused (`business/changes.py`).

## Prices

An asset's script runs in its own Node process, with the network and nothing else (`technical/scripts.py`), for at most 2 minutes:

```js
exports.getPrices = async (from, to) => ({
  prices: { '2026-12-29': 1234.5 },  // as traded that day, in the basket's currency
  splits: { '2026-06-01': 2 },       // optional: 1 share became 2
  currency: 'INR', name: 'A Ltd',    // optional; another currency than the basket's is refused
});
```

- `exports.getValue = async () => 1234.5`, as in Wealth Atlas, works too, but gives only today's price.
- A stock gets the Yahoo template when it is added. The templates are in `configs/scripts/`: Yahoo (all markets), NSE's daily files, and an empty `getValue`. The indexes use the Yahoo one.
- **A stock of another market is converted in its script:** `configs/convert.js` is added to the Yahoo template. Each day has its own rate, a day without one the rate before it, and
  without a rate in 7 days there is no price. Only the converted price is saved, so growth has the currency's part in it and the app can't show that apart.
- **Its symbol ends with the market** (`ASME.DE`, `VOD.US`); one of the home market of the currency has no ending. `config.place` reads it. A market is known by its currency, one each.
- A day's price is final when the day is over in the stock's own market.
- **A price of a past day is final** and never changes. Today's is replaced until the day is over at the exchange. An uploaded price wins over the script's.
- **Only what is missing is asked for:** all days the first time, then from 7 days before the last one, to catch prices and splits published late.
- A script that was wrong: correct it, then "Fetch all again" replaces everything it gave, and keeps uploaded prices.
- **A script that divides old prices by later splits, as Yahoo does, must multiply them back.** The template does.

## Finding stocks

A scan searches only the home market of the basket's currency, for now (`plan.md`).

The "Find stocks" tab of a basket, one button. `technical/finder.py` runs a scan in the background, `business/ranking.py` scores and picks, `business/plan.py` says what to do.

```mermaid
flowchart LR
    bio["Bio, names of what is held"] -->|Claude| angles["2 to 4 searches"]
    angles --> read["Screen; figures and 2 years of prices, up to 250"]
    own["The basket's own stocks"] --> score
    read --> score["Score all together"] --> best["Best of each search, in turns"]
    best --> belongs["Claude takes out what the bio doesn't ask for"] --> short["Shortlist"]
    short --> check["Claude checks each once on the web, and what is held"]
    check --> plan["Plan: verdicts and amounts"] --> compare["Claude compares them"]
```

- **Searches** (`advisor/rules.py`, `Angle`): Claude turns the bio into a few, each another way to be right for the basket. When fewer than 3 companies pass for each stock wanted, it is
  asked to widen them, at most twice; one that can't be used is left out when another works. They are kept while the bio and the holdings stay the same, so that scans can be compared.
  The user can set their own, one search (`from_bio` false).
- **Read:** an equal part of the 250 for each search, the largest first; what one leaves goes to the others. A score is a rank among comparable stocks, so it needs all of
  these, not only the few that go on.
- **The basket's own stocks**, held or not bought yet, are read and scored too, past the searches. Sold ones come back only through a search.
- **Can't be bought:** no price, under a year of prices, too little traded, moves too much, results too soon. The limits are `Limits` in `ranking.py` and `min_turnover` of the currency.
- **Score:** value, quality, growth and trend, each 0 to 100: the share of comparable stocks that this one beats. The first three within the sector (with 8 or more known there),
  trend among all. Trend leaves out the last month. The four count equally. A loss is the worst value, not an unknown one; a score with under half of its figures is unknown, and then
  the stock is not picked.
- **What belongs** (`advisor/belongs.py`): no filter knows who makes electric cars, and investment trusts pass most of them. Claude sees name, industry and business of the best 30, 15 in
  one question. When this fails, the scan goes on and says so.
- **Shortlist:** 1.5 times the free places, 6 to 20 stocks, without those that a pick would refuse for their sector or because they move with another.
- **Checks:** each stock once, 8 at a time. New ones and those not bought yet: does something speak against buying (`advisor/opinion.py`)? "Skip" is for another business, misleading figures or a
  specific risk, never for the price (the user's choice, 29 December 2026). Held ones: does the reason in the notes of the buys still stand (`advisor/holding.py`)?
- **Pick:** by score, at most a third of the wanted stocks per sector, none that moves with something held or picked (correlation over 0.8). **There is no second round:** when many are skipped there are
  fewer picks and the rest stays cash. When a check fails, the pick stands and is marked as not checked.
- **Comparison** (`advisor/comparison.py`): one question over all of them, without web search. It is advice and changes nothing in the plan. When it fails, the plan stands.
- **What Claude hears:** names, figures, scores, the bio, the notes of the buys. Never quantity, cost, growth or amounts.
- **The score has not been tested on past data**, and the page says so. Value, quality and growth can't be with free data: see `data-sources.md`. Every scan is saved with all stocks to
  judge it later.
- **Time:** under 2 minutes for 194 companies and 15 checks, at effort `low` (one scan, 29 December 2026): reading 30 s, checks 65 s. Each check took 22 to 37 s.
- **The command that runs Claude names its provider** (Settings page): `claude-personal` alone uses the one that was used last, and on 29 December 2026 that was not Anthropic.

### The plan

One line for each stock held or to buy. The first verdict that applies:

| Verdict | When |
|---|---|
| Sell | Claude's check says "broken", with a source |
| Trim | Over the most in one stock, or its sector is over the most in one sector |
| Look closer | Score under 30; score or volatility unknown; moves too much or too little traded; Claude is unsure, failed, or said "broken" without a source |
| Buy more | Under its target by 2% of the basket or more, score 50 or more, the reason stands, no results within 5 days, cash for it |
| Buy | A pick for a free place |
| Hold | The rest |

- **Limits**, the user's, in % of the basket: most in one stock 20, most in one sector 35, cash to keep 5. And how many stocks, 10.
- **Target:** the value less the cash to keep, less for a stock that moves more, none over its limits (`split_money`). What finds no place stays cash.
- **Trim** is down to the target, in a sector the lowest score first, until it is under the limit. A stock over its target but under the limits runs on: cutting winners costs fees and works against the trend.
- **Buys** take the cash, with sales and trims, less the cash to keep: the best score first, up to the target, whole shares. A pick whose target buys no share gives its place to the next.
- Trades under 2% of the basket are left out, except sales. Cash under the limit stops buys and never causes a sale. **A weak score alone never says sell.**
- **A missing price** makes the value unknown: verdicts, no amounts, no trims. A stock that Yahoo's screener doesn't know, or from another market, is "not scored"; its value counts.
- **Stability**, now and after: volatility of the last year's daily returns at today's weights, cash as 0, unknown with under 120 common days. An index beside it is in its own currency.
- A trade or a move of money after the scan makes the plan out of date (`finder.book`), and the page says so.

## Settings and the list of stocks

- **Markets and indexes belong to the basket.** What a new one starts with, and the indexes offered first, are in `configs/currencies/`. Any other symbol is tried before it is saved.
  The prices of an index are kept under its symbol and the basket's currency, so each one brings its own history and they never mix.
  A basket has 0 to 5 (table `compared`). The chart has every day on which one of them has a close; without any, the days of the stocks.
- `technical/settings.py`: the command that runs Claude, its model and effort. Saved in the database; until then the defaults in `configs/claude.yaml` count. The command is run without a shell, and only a
  program whose name starts with `claude` is taken.
- `technical/stocks.py`: every stock of a market with its name, for suggestions while typing. Read from Yahoo's screener (5 to 10 seconds) once a week, kept in `stocks/` beside the database.
- **The pages are about stocks only.** A stock is chosen from that list and gets the Yahoo script by itself. Another script can be set under "Edit" on the stock's page. A buy of a stock that is
  not in the basket adds it in the same save.

## Claude's tools

`uv run baskets mcp` (`.mcp.json`) gives Claude Code the tools in `technical/tools.py`. Each is one call to the running app on port 8770 (`BASKETS_URL` for another), so the
rules and figures are the same as in the pages. The skills in `.claude/skills/` say what to do with them: `basket-find`, `basket-record`, `basket-review`.
A new tool is a route in `server.py` and a function in `tools.py`.

## Alerts

The watcher runs every 30 minutes while the basket's market is open and once after its close. After a gap it checks what it missed.

| Alert | When |
|---|---|
| Sell: price | The price passes the asset's sell price, below or above |
| Sell: news | Claude judges that news breaks the reason it was bought for, from the note of the buy |
| Review | The review date has come |
| Results soon | Results within 3 days |
| Buy | A stock on the basket's watch list reaches its buy price |

- Sell prices, buy prices and review dates are not kept yet. Each is added together with the alert that uses it.
- One alert per stock and cause until the user marks it done or the cause goes away, then comes back.
- Claude is asked only about headlines not judged before.
- An alert is saved first, then sent, and sent again if ntfy failed. The app lists all of them.
- The phone message has the stock and the reason, never amounts or quantities.
- **A watcher that stopped must be noticed:** the page shows its last check, and a source failing for a day is itself an alert.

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

An unknown price is an error (503), so Wealth Atlas keeps the value it has. What is not tested yet: `docs/bugs.md`.
