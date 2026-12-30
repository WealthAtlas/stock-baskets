# Architecture

How the code is built. When code and this file differ, the code wins and this file gets fixed.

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
    CC["Claude Code: skills"] --> mcp["mcp/: tools"] <-->|"socket"| copy["the page on 8772, without a server"]
    UI -->|"Discuss with Claude"| runner["wealth-runner: its own repo"] -->|"opens"| CC
    copy -->|"unit price"| runner
    WA["Wealth Atlas value script"] -->|"unit price only"| runner
    watcher["to build: watcher"] -.-> business
    watcher -.-> ntfy["ntfy: phone"]
```

## The parts, kept apart

Decide which part a change belongs to before writing it.

| Part | Where | Does | May import |
|---|---|---|---|
| Business | `src/baskets/business/` | Growth, holdings, contributions, uploaded prices, scoring stocks, the case of each and what to do now | Itself, `advisor` |
| Claude's questions | `src/baskets/advisor/` | One file per question: instructions, data, shape of the answer | Itself |
| Technical | `src/baskets/technical/` | Database, price scripts, Yahoo's screener, Claude's tools, Claude CLI, web server | Everything |
| UI | `web/src/` | Pages draw what `api()` answers. They work out no figure | |
| Business, the copy | `web/src/business/` | The same in TypeScript, file by file, for the app without a server (`no-backend.md`) | Itself (lint) |
| Claude's questions, the copy | `web/src/advisor/` | The same in TypeScript, word for word | Itself, types of `business/` |
| Technical, the copy | `web/src/local/` | The same without a server: database (Dexie), prices, alerts, backups, scans, news, Yahoo and Claude through the runner, `jobs.ts` for what goes on after a reload, and `routes.ts`, which answers what the pages ask. `api.ts` uses it in the `standalone` build | Everything but the pages. Only `net.ts` calls out (lint) |

Business code gets prices, news and Claude passed in, and never imports `yfinance`, `sqlite3` or `fastapi` (`tests/test_architecture.py`).
**Until the Python code goes, a change to a figure, a route or a table is made in both.** `ops/compare.py` (figures) and `ops/compare_routes.py` (whole sessions of the app, with made-up answers of Claude) ask both the same about a copy
of the real database and about random baskets, and fail on any difference. Both are among the checks.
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
| The prices and day to act at: what is allowed, reached, kept | `case` | `store` |
| What to do now: sell, trim, buy, amounts, limits | `plan` | `today` |
| What Claude is asked | `advisor/` (one file per question) | `claude` (how it is run) |
| Stock names while typing | | `stocks` |
| A currency, its market and indexes | | `configs/currencies/`, `config` |
| Alerts: what is new; when to look, the phone | `alerts` | `watch` |
| An analysis: what is held and followed, without a scan | `ranking` (`score`) | `finder` (`analyze`) |
| The daily news of what is held | `case` (`hear`) | `news` |
| A setting | | `settings` |
| Logs | | `logs`, then its routes in `server` |
| A tool for Claude Code | | `tools`, a route in `server`, `.claude/skills/` |

| Page or piece | In `web/src/` |
|---|---|
| Dashboard; list of baskets; one basket; one stock; alerts; logs; settings | `pages/Dashboard`, `Baskets`, `Basket`, `Stock`, `Alerts`, `Logs`, `Settings` |
| The tabs of a basket: What to do; Find stocks; Performance; Changelog, of a stock too | `pages/Now`; `Find`; `Results`; `Changelog` |
| What Claude found, and how far it is | `pages/Check` |
| What a company does and its figures, on the page of a stock | `pages/Company`, from `Finder.company` |
| Forms | `pages/dialogs`, `StrategyDialog`, `CaseDialog`, `StockPicker` |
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

## Strategy, cases and what to do now

The user's choice (29 December 2026): **no fixed percentages or formulas for when to buy, when to sell and how much**. Claude judges them for each stock; code gives it the figures,
refuses what can't be right, keeps the user's limits and watches. Not intraday: a price that is reached is a reason to look at the news, never a sale by itself.

- **Strategy** (table `strategies`, every version): words on how valuation, quality, growth, trend and news are weighed, and how much each score counts, 0 to 3.
  The user writes it, or has Claude draft it from the bio (`advisor/strategy.py`; saves nothing). Every question to Claude hears it. The limits are with the scan's rules (table `rules`).
- **Case** (table `cases`, every version, the last one counts; `business/case.py`): what Claude found on one stock, its share of the basket, the price to buy at, to sell under, the
  target, the day to look again, and what would prove it wrong. Kept in the basket's currency, with the exchange rate of that day for the price in the stock's own.
  So a sell price of a foreign stock has the currency's moves in it.
- **Refused and noted in the case** (`checked`): a sell price not under the price to buy at, a target not over it, a day not in the future, any price when today's is unknown.
- **The user's own prices, day and share win** (`by` is "you"): later checks change only the findings, and the day once it has come. "Let Claude set them" gives them back.
- A split divides the prices of a case made before it. A check that fails leaves the case as it was, with the error. A sell price that goes down says from where.

**What to do now** (`business/plan.py`, put together by `technical/today.py`) is worked out at every look from today's prices, holdings and cases, so it is never out of date and a trade needs no
new scan. The first that applies:

| Verdict | When |
|---|---|
| Sell | Claude's check says "broken", with a source |
| Trim | Over the most in one stock, or its sector is over the most in one sector |
| Look closer | Held: under its sell price, target reached, review day come, no or an old price, Claude unsure, not checked, or given no place. Followed: review day come, or at its price while Claude said wait |
| Buy more | Under the share it deserves by 2% of the basket or more, nothing speaks against it, cash for it |
| Buy | Followed, "fits", at its price or lower, a free place and cash |
| Wait | Followed, and one of these is missing; the reason says which |
| Hold; Don't buy | The rest; what Claude skipped or gives no place |

- **Limits**, the user's, in % of the basket: most in one stock 20, most in one sector 35, cash to keep 5. And how many stocks, 10, and whether the broker sells parts of a share.
- **Buys** take the cash, with sales and trims, less the cash to keep: the largest share first, up to it. **Trims** go down to the limit, in a sector the least wanted first. A stock over
  its share but under the limits runs on.
- Trades under 2% of the basket are left out, except sales. An old price (5 days) or a missing one sets off no price and no buy. An unknown value of the basket: verdicts, no amounts.
- **At risk:** what is lost if every held stock falls to its sell price. Unknown when none has one, and those without are named.

## Finding stocks

One button. `technical/finder.py` runs a scan in the background, `business/ranking.py` scores and makes the shortlist.

```mermaid
flowchart LR
    bio["Bio, strategy, names of what is held"] -->|Claude| angles["2 to 4 searches"]
    angles --> read["Screen every market; figures and 2 years of prices, up to 250"]
    own["The basket's own stocks"] --> score
    read --> score["Score all together"] --> best["Best of each search, in turns"]
    best --> belongs["Claude takes out what the bio doesn't ask for"] --> short["Shortlist"]
    short --> check["Claude checks each once on the web, and what is held: findings and prices"]
    check --> compare["Claude compares them: the share of each"] --> cases["Cases saved, picks followed"]
```

- **Searches** (`advisor/rules.py`, `Angle`): Claude turns bio and strategy into a few, each another way to be right for the basket, used in every market. When fewer than 3 companies pass for each stock
  wanted, it is asked to widen them, at most twice; one that can't be used is left out when another works. They are kept while bio, strategy, markets and holdings stay the same.
  The user can set their own, one search (`from_bio` false).
- **Markets:** a market cap in a filter is in the basket's currency and converted. A company listed in several is read once, known by its name (`plain`): the home market first, then the
  US. The least turnover is of the market that is bought in.
- **Read:** an equal part of the 250 for each search and market, the largest first; what one leaves goes to the others. A score is a rank among comparable stocks, so it needs all of
  these, not only the few that go on.
- **The basket's own stocks**, held or followed, are read and scored too, past the searches. Sold ones come back only through a search.
- **Can't be bought:** no price, under a year of prices, too little traded. How much it may move, and results that are near, are Claude's to judge.
- **Score:** value, quality, growth and trend, each 0 to 100: the share of comparable stocks that this one beats. The first three within the sector (with 8 or more known there),
  trend among all, without the last month. Each counts as the strategy says. A loss is the worst value, not an unknown one; a score that counts with under half of its figures is unknown,
  and then the stock is not picked. The score only decides which stocks Claude looks at.
- **What belongs** (`advisor/belongs.py`): Claude sees name, industry and business of the best 30, 15 in one question. When this fails, the scan goes on and says so.
- **Shortlist:** 1.5 times the free places, 6 to 20 stocks, a third of them in one sector at most, none that moves with something held or before it (correlation over 0.8).
- **Checks:** each stock once, 8 at a time: does something speak against buying, is it hyped, or cheap because its business is being worn away (`advisor/opinion.py`), or does the reason in the notes of the buys still stand (`advisor/holding.py`)? Both set the
  prices and the day (`advisor/levels.py`). One stock can be checked again alone, in under a minute; that keeps its share.
- **Comparison** (`advisor/comparison.py`): one question over all of them, without web search, says how much of the basket each deserves, 0 for no place. When it fails, a new stock waits
  without a share and a held one keeps the one it had.
- **Picks** are put into the basket and followed. A later scan takes out what an earlier one put there and it no longer picks, unless it was bought or the user set its prices.
- **What Claude hears:** names, figures, scores, limits, the strategy, the notes of the buys, the prices it set before. Never quantity, cost, growth or amounts.
- **Neither the score nor Claude's judgement has been tested on past data**, and the page says so. Claude's can't be: a model may remember how the past turned out. Every scan and case is saved, to
  judge them later (`plan.md`).
- **Time:** 3 minutes 15 seconds for 251 companies in three markets and 15 checks, at effort `medium` (one scan, 29 December 2026): reading 40 s, checks 2 minutes.
- **The command that runs Claude names its provider** (Settings page): `claude-personal` alone uses the one that was used last, and on 29 December 2026 that was not Anthropic.

## Analyzing a basket

"Analyze" under "What to do" (`Finder.analyze`): is what is there still right? Find stocks asks what else could be bought, and has to check what is held too, to compare. So What to do shows what Claude said of the whole in whichever ran last (`on_the_whole`), and the Find stocks tab shows only what was not held.

- What is held and followed is read, checked and compared as in a scan, and the cases are saved. **It adds no stock and takes none out.** It runs only when the user asks, and after 7 days the page says that it is old.
- **Scores** need companies to rank among, so today's figures are compared with those that the last scan read. The page gives its day. Without a scan the scores are unknown. The check of one stock does the same.
- **When no stock could be checked** (Claude's limit is reached), an analysis or a scan saves nothing and says why. When only the comparison fails, the checks are kept and so is the last view of the whole.
- Saved in its own table (`analyses`), so that the last scan stays what the scores are compared with. Cases are read again before they are saved: prices that the user set meanwhile win.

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

`mcp/server.js` (`.mcp.json`) gives Claude Code the tools in `mcp/tools.js`. Each is one question to **the open page on port 8772**, answered by the same routes as the pages
(`web/src/local/bridge.ts`), so the rules and figures are the same. The Python app on 8770 and its data are not reached any more; `uv run baskets mcp`, the same tools for it, goes with Python.

- **Both ends prove that they know a code** (`mcp/.token`, made at the first start, put in the page's Settings once): a price script may use the network, and could play the page or Claude.
- **The port (47616) is taken by the first question and given back 2 minutes after the last,** so that a session that only develops keeps no other from the baskets. Two at the same time can't.
- **The page looks for it every 3 seconds,** by the clock of a worker: the browser slows down the timers of a page behind the terminal. A question waits 20 seconds for the page.
- One tab answers, and a second browser never takes its place. Phone topic, backups and logs are not for Claude.

 The skills in `.claude/skills/` say what to do with them: `basket-find`, `basket-record`, `basket-review`.
A new tool is a route in `web/src/local/routes.ts` and an entry in `mcp/tools.js`.

"Discuss with Claude" on a basket (`discuss` in `web/src/api.ts`) asks the `wealth-runner` repo's service on `127.0.0.1:8771` to open a terminal with
`/basket-review` for it. The page sends only the task and the basket's id. Its command is in that repo's `settings.json`, not on the Settings page here.

## Alerts

`technical/watch.py` looks after each refresh of the prices, every 30 minutes, at the baskets that are due: while one of their markets is open (`hours` in `configs/currencies/`), and once from 30
minutes after a close, later when the Mac slept then. `business/alerts.py` says what is new. Holidays are not known, and a look on one does no harm.

- **What gives an alert** is a line under "To do" (`plan.py`), by its causes (`Line.causes`), whose names stay the same while the words change. "Not checked yet", a check that failed and a stock
  without any price are shown under "To do" but have no cause: nothing happened to the stock.
- **One alert for each stock and cause until the cause is over.** One that comes back on the same day is the same alert, so a price that goes to and fro over a line is told once a day at most.
- **News** (`technical/news.py`, `advisor/news.py`): Claude looks once a day for each held stock (the user's choice, 29 December 2026), in the hour before its own market opens, or later when the Mac slept then.
  It says "nothing" unless something new touches the reason for holding it. Otherwise the verdict in the case changes, and the basket is looked at for alerts at once. The prices to act at, the day and the
  share stay: set again every day, a sell price would go down with the stock. A doubt from the news is a cause of its own for each day, so it is told beside an older doubt. A look that failed is
  tried again at the next refresh, 3 times a day, and then told. Every answer is kept (table `news`).
- **No price to act on** sets off nothing and ends nothing. Nor does a basket without a known value.
- **What came and went while the Mac slept is not told:** an alert is about what to do now.
- **Saved first, then sent**, one message for each basket. What ntfy did not take is tried again at the next look, and dropped when it is over by then. An answer that got lost can send a message twice.
- **ntfy.sh is public:** the topic is all that protects it. So it is random, new each time it is turned on, never in the logs, and the message has the names of basket and stock, what to do and why, never amounts
  or quantities. It counts only in the folder where it was turned on: a copy of the database sends nothing. Limits (docs.ntfy.sh/publish, 29 December 2026): 4,096 bytes a message, 250 messages a
  day, kept 12 hours for a phone that is off.
- **A watcher that stopped must be noticed:** the Alerts page shows the last look and says when one is overdue. Prices of a held stock that could not be read for a day, or that are older than 5 days, are
  an alert. An app that is not running can't tell the phone.

## Wealth Atlas

The page on 8772 gives each new unit price to the `wealth-runner` (`web/src/local/unitPrices.ts`), which keeps the last one and answers also when the page is closed:
`GET /unit-price/<basket>` gives `{"price": 112.4, "currency": "INR", "as_of": "2026-12-29"}`, only to the origins of its settings. The Wealth Atlas asset is market-priced, with units recorded and this value script:

```js
exports.getValue = async function () {
  const r = await fetch('http://127.0.0.1:8771/unit-price/1');
  if (!r.ok) throw new Error('Stock Baskets has no price');
  return (await r.json()).price;
};
```

No price yet is an error (404), so Wealth Atlas keeps the value it has. When the price becomes unknown, the last known one stays, with its day. The Python app still answers at its old address, for its own data. What is not tested yet: `docs/bugs.md`.
