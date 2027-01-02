# Architecture

How the code is built. When code and this file differ, the code wins and this file gets fixed.

## The picture

There is no server: the page holds the data and works out the figures, in the browser. What a page can't do is done by [`wealth-runner`](https://github.com/WealthAtlas/wealth-runner),
a small service on the Mac that knows nothing about baskets.

```mermaid
flowchart LR
    pages["web/src/pages"] --> api["api.ts"] --> routes["local/routes.ts"]
    routes --> business["business/: figures"]
    routes --> store[("local/store.ts: IndexedDB")]
    routes --> finder["local/finder.ts, news.ts: jobs"] --> business
    finder -.->|"its questions"| advisor["advisor/"]
    work["local/work.ts: every 30 s"] --> watch["watch.ts: alerts"]
    routes --> net["local/net.ts"]
    finder --> net
    work --> net
    net --> runner["wealth-runner, on the Mac"]
    runner --> yahoo["Yahoo"]
    runner --> script["price script: Node with the network only"]
    runner --> cli["Claude CLI: web search only"]
    runner --> disk[("backups, unit prices")]
    runner -->|"Claude in terminal"| CC["Claude Code: skills"] --> mcp["mcp/: tools"] <-->|"socket"| routes
    WA["Wealth Atlas value script"] -->|"unit price only"| runner
```

## The parts, kept apart

Decide which part a change belongs to before writing it.

| Part | Where | Does | May import |
|---|---|---|---|
| Business | `web/src/business/` | Growth, holdings, contributions, uploaded prices, scoring stocks, the case of each and what to do now | Itself (lint) |
| Claude's questions | `web/src/advisor/` | One file per question: instructions, data, shape of the answer | Itself, types of `business/` |
| Technical | `web/src/local/` | Database (Dexie), prices, alerts, backups, scans, news, Yahoo and Claude through the runner, and `routes.ts`, which answers what the pages ask | Everything but the pages. Only `net.ts` (the runner), `bridge.ts` (Claude Code) and `sync.ts` (the cloud) call out |
| UI | `web/src/`, `pages/` | Pages draw what `api()` answers. They work out no figure | |
| Claude's tools | `mcp/` | One question to the open page each, no rules | Nothing of `web/` |

Business code gets prices, news and Claude's answers passed in, and never reaches the database or the network. A route checks the input, calls the code and returns its answer.

## Where to look

Start with the row that fits and open other files only when these point to them. The first lines of a file say what it does. A file has one
subject: a second one gets its own file and a row here.

| Task | `business/` | `local/` |
|---|---|---|
| Growth, units, contributions, a stock over time | `growth` | |
| What the pages show: summary, charts, pies, the dashboard | `overview` | its route in `routes` |
| What an event may do; correcting one | `changes` | `store` |
| Tables, a new version of the database | | `db`, `store` |
| Backups | | `backup` |
| Sync with other devices: what is in it, putting it in place, when | | `sync`, `work`; `docs/sync.md` |
| The runner and its code; a program run on the Mac | | `net`; `programs` |
| Which source answers for a market; another source | | `sources` |
| Yahoo: its addresses and session; what its answers mean | | `yahooCalls`; `yahoo` |
| Prices: when asked, running a script, a template | `upload` | `prices`, `scripts`, `configs/run-script.mjs`, `configs/scripts/` |
| A scan: searches, order of the steps | `ranking` (score, shortlist, pick) | `finder`, `sources`, `market` |
| Going on with a scan after the page was closed | | `jobs` |
| The prices and day to act at: what is allowed, reached, kept | `case` | `store` |
| What to do now: sell, trim, buy, amounts, limits | `plan`, `today` | `plans` |
| What Claude is asked | `web/src/advisor/` (one file per question) | `claude` (how it is asked, its settings) |
| Stock names while typing | | `stocks` |
| A currency, its market and indexes | | `markets` |
| Alerts: what is new; when to look | `alerts` | `watch` |
| An analysis: what is held and followed, without a scan | `ranking` (`score`) | `finder` (`analyze`) |
| The news of what is held | `case` (`hear`) | `news` |
| What runs by itself while the page is open | | `work` |
| Logs | | `logs`, then its routes in `routes` |
| A tool for Claude Code | | `bridge`, a route in `routes`, `mcp/tools.js`, `.claude/skills/` |

| Page or piece | In `web/src/` |
|---|---|
| Dashboard; list of baskets; one basket; one stock; logs; settings | `pages/Dashboard`, `Baskets`, `Basket`, `Stock`, `Logs`, `Settings` |
| The tabs of a basket: What to do; Find stocks; Performance; Changelog, of a stock too | `pages/Now`; `Find`; `Results`; `Changelog` |
| What Claude found, and how far it is | `pages/Check` |
| What a company does and its figures, on the page of a stock | `pages/Company`, from `company` in `local/finder` |
| Forms | `pages/dialogs`, `StrategyDialog`, `CaseDialog`, `StockPicker` |
| Routes; sidebar; colours and type; charts; shared pieces; the backup notice; the sync notice | `App`; `Layout`; `theme`; `Chart`; `ui`; `Backup`; `Sync` |
| Types, calls, number formats; errors in the page, sent to the logs | `api`; `main` |

## Stack

React, TypeScript, MUI, MUI X Charts and Dexie with `pnpm`; Node 25+ for the tools and the checks. A push to `main` that changes `web/` or `configs/` is checked, built
and published by `.github/workflows/deploy.yml` to this repo's GitHub Pages, `https://wealthatlas.github.io/stock-baskets/`.

```sh
node ops/check.mjs                  # every check, side by side, only for what changed. Runs by itself when Claude finishes
pnpm --dir web dev                  # http://localhost:5173, which has its own empty database
pnpm --dir web build                # only to try a build: the published one is made by the workflow
```

`ops/check.mjs` also breaks each changed line of the code that works out figures (`MONEY`) on purpose, and wants a test that fails for it.
`// no mutate: <why>` above the line is only for a break that changes nothing real.

## The data

- **It is in the browser, by address.** The address is `https://wealthatlas.github.io/stock-baskets/`; under any other the page is empty, and on another device until it is connected (Settings → Sync). Wealth Atlas is at the same origin, so
  names in `localStorage`, IndexedDB and `navigator.locks` must not be the same as there, and clearing the data of the site clears both apps.
- **A backup is written to the Mac** (`~/Library/Application Support/wealth-runner/backups/stock-baskets/`) within a minute of each change, and once a day for the prices. The runner keeps the last
  10, and the last of each of 30 days. An empty database is never written, and offers the last backup. What a restore, a file or the cloud is about to replace is written first, under `stock-baskets/replaced`: among the backups
  it would be the last one. When that fails, nothing is replaced until the user says "anyway". A dev server writes under `stock-baskets-dev`. An imported file never sets the command that runs Claude.
- **Every device has the same data by sync,** through an encrypted copy in the cloud. Each sync replaces one side, so every change to a synced table goes through `store.write`, or a pull
  erases it. What is synced and when: `sync.md`.
- **A new version of the tables** is a version in `local/db.ts` with its upgrade, `VERSION` in `local/backup.ts` with a way to read an older backup, and `VERSION` in `local/sync.ts`. A new table is added to `KEPT`
  and so synced whole, unless `sync.ts` says otherwise.
- **The runner does anything for who has its code,** so the code is only in this browser's `localStorage`: never in a backup, a log or a price script. A price script can use the network, so it can call the runner, but
  can't read the code. Nothing that others wrote (a script, a web page, Claude's answer) may run in this page. A value script of Wealth Atlas can read the code and the baskets, because it runs at the
  same origin: accepted for one simple address (the user's choice, 30 December 2026).
- `navigator.storage.persist()` asks Chrome not to clear it.
- **One tab does the work** (`navigator.locks`), or two would ask and send twice.
- **What takes minutes is a job** (`local/jobs.ts`). Every answer that it got from outside is saved, so a page closed halfway starts the job from the top, with the same answers, and asks only
  for what is missing. Its result is saved in one go. After 6 hours it has to be started again. The answer on each stock is shown as it comes (`checks` of the job), before that.

## Logs

The Logs page is how the user finds out why something happened. A change that can fail or decide something leaves a row there.
It is for debugging live: the last 1000 rows, in the memory of the tab, gone at a reload. A second tab does not show what the one that does the work did.

- **In `local/`:** `note` in `logs.ts` with a source and a plain message that names the stock.
- **A call to an outside service:** wrap it in `logs.call`, which logs the request, the time taken, a short answer and a failure.
- **Routes and pages:** nothing to do. Changes, failures and slow reads are logged with their answer, and errors in the page too.
- **Levels:** `INFO` is normal, `WARNING` failed or needs a look, `ERROR` is a bug. "Problems only" shows the last two.
- **Leave out** what repeats every minute and worked. No code reads the rows to decide anything.

## Growth

The one piece of maths that everything rests on. Holdings, value and unit price are worked out from the events, never stored.

**Events:** `money_in`, `money_out`, `buy`, `sell`, `dividend`, `split`. Each has a day, and a note for the changelog. Amounts are in the basket's currency, fees included.

- Value = cash + each holding at its close. Unit price = value / units.
- The first money buys units at 100. Later money buys, and withdrawn money sells, at that day's unit price *before* the event.
- Buying, selling and dividends move money between cash and stocks. They never change the number of units.
- **A buy that costs more than the cash that was free that day is refused** with the missing amount. With `add_capital` the difference is added as
  `money_in` in the same save. Cash that a later event spends is not free.
- Money from a sale stays in the basket as cash until it is used or withdrawn.
- **Splits:** prices are as traded that day, so the value is `quantity held that day x price`. Only a price from before a split, used on or after its day, is divided
  by the ratio. A script tells of splits; they are saved with its prices and put among the events when these are read. One recorded by hand within 7 days of it
  counts instead. A price that moves by 1.7 times or more without a split is shown as a warning: it is probably one that nobody recorded.
- **Contributions:** the units are constant between two moves of capital, so an asset's part of the growth is `its gain in that time / units`, added up over all of them.
  The parts add up to the growth exactly, sold assets, fees and dividends included.
- **IRR** (`yearly`, `overview.ts`): the yearly rate by when capital came and went. The unit price says how the stocks did, the IRR how the user's money did. An index gets the same money on the same days. Not told in the first 180 days, where a
  few weeks would be blown up to a year.
- **The order within a day:** splits, then money in, then the rest as recorded.
- **Baskets are never added up**, on the dashboard either: each is judged by itself, against its own indexes (the user's choice, 29 December 2026).
- **No close for a day** (holiday, gap): use the last one before it, and say how old it is. No close at all: the value is unknown, not 0.
- **Money that came in or went out while the value was unknown** makes the units and the unit price unknown from then on, until the missing close arrives.
- **Units move at the day's close**, so the units of today's money can change until the market has closed. The page says so.
- A whole basket can be deleted by the user, with everything in it.
- Correcting a mistake: an event can be edited or deleted by the user, and everything is worked out again. The `money_in` added with a buy is linked to it, and
  shrinks or is deleted with it; it grows only when the user agrees. What would make a later event impossible is refused (`business/changes.ts`).

## Prices

An asset's script runs on the Mac, in its own Node process with the web (ports 80 and 443) and nothing else, for at most 2 minutes. `local/scripts.ts` has the runner start it inside macOS's sandbox, as Node's own lock still lets
a script reach other programs on the Mac (cmux, IB Gateway), and checks its answer:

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
- **Its symbol ends with the market** (`ASME.DE`, `VOD.US`); one of the home market of the currency has no ending. `place` in `local/markets.ts` reads it. A market is known by its currency, one each.
- A day's price is final when the day is over in the stock's own market.
- **A price of a past day is final** and never changes. Today's is replaced until the day is over at the exchange. An uploaded price wins over the script's.
- **Only what is missing is asked for:** all days the first time, then from 7 days before the last one, to catch prices and splits published late.
- A script that was wrong: correct it, then "Fetch all again" replaces everything it gave, and keeps uploaded prices.
- **A script that divides old prices by later splits, as Yahoo does, must multiply them back.** The template does.

## Strategy, cases and what to do now

The user's choice (29 December 2026): **no fixed percentages or formulas for when to buy, when to sell and how much**. Claude judges them for each stock; code gives it the figures,
refuses what can't be right, keeps the user's limits and watches. Not intraday: a price that is reached is a reason to look at the news, never a sale by itself.

- **Strategy** (table `strategies`, every version): words on how valuation, quality, growth, trend and news are weighed, how much each score counts, 0 to 3, and the target, in % a year: 20 until the user sets another.
  The user writes it, or has Claude draft it from the bio (`advisor/strategy.ts`; saves nothing). Every question to Claude hears it. The limits are with the scan's rules (table `rules`).
- **No target return** (the user's choice, 2 January 2027): nobody knows it beforehand. Claude aims for the most that the risk in the bio allows (`GOAL` in `advisor/model.ts`), a moderate one when it says nothing, and only for what should beat the basket's indexes. What it came to is shown as the IRR.
- **Case** (table `cases`, every version, the last one counts; `business/case.ts`): what Claude found on one stock, its share of the basket, the price to buy at, to sell under, the
  target, the day to look again, and what would prove it wrong. Kept in the basket's currency, with the exchange rate of that day for the price in the stock's own.
  So a sell price of a foreign stock has the currency's moves in it.
- **Refused and noted in the case** (`checked`): a sell price not under the price to buy at, a target not over it, a day not in the future, any price when today's is unknown.
- **The user's own prices, day and share win** (`by` is "you"): later checks change only the findings, and the day once it has come. "Let Claude set them" gives them back.
- A split divides the prices of a case made before it. A check that fails leaves the case as it was, with the error. A sell price that goes down says from where.

**What to do now** (`business/plan.ts`, put together by `business/today.ts`) is worked out at every look from today's prices, holdings and cases, so it is never out of date and a trade needs no
new scan. The first that applies:

| Verdict | When |
|---|---|
| Sell | Claude's check says "broken", with a source |
| Trim | Over the most in one stock, or its sector is over the most in one sector |
| Look closer | Held: under its sell price, target reached, review day come, no or an old price, Claude unsure for under 3 days or without a review day, not checked, to make way for a better one, or to buy more of after another check. Followed: review day come, at its price while Claude said wait, or to buy after another check |
| Buy more | Under the share it deserves by 2% of the basket or more, nothing speaks against it, cash for it |
| Buy | Followed, "fits", at its price or lower, a free place and cash |
| Wait | Followed, and one of these is missing; the reason says which |
| Hold; Don't buy | The rest, with "Keep for now, don't add more" for an open doubt or a share of 0; what Claude skipped or gives no place |

- **A held stock makes way for a better one** (the user's choice, 2 January 2027) only when that can't be bought beside it: no free place, no cash over what is to be kept, or its sector at its limit; and not in its first 30 days. Until then a
  share of 0 means only that no more is bought. Claude hears since when it is held, and that only something new makes it unsure in that time. "Broken" with a source says sell on any day, and the user's own share of 0 always asks for a look.
- **A known doubt is no task**: after 3 days it waits for its review day under Hold. It stays a cause, so it is not told again.
- **Limits**, the user's, in % of the basket: most in one stock 20, most in one sector 35, cash to keep 5. And how many stocks, 10, and whether the broker sells parts of a share.
- **Buys** take the cash, with sales and trims, less the cash to keep: the largest share first, up to it. **Trims** go down to the limit, in a sector the least wanted first. A stock over
  its share but under the limits runs on.
- **A buy needs a check of the last 14 days** (the user's OK, 31 December 2026). So does buying more, and one that is under its share only because its price fell since the check needs a new one, whatever its age: else the app
  would buy more of a loser all the way down to its sell price. Such a stock says "Look closer" and takes no cash or room from the others. It is an alert only when a followed one came to its price to buy at.
- Trades under 2% of the basket are left out, except sales. An old price (5 days) or a missing one sets off no price and no buy. An unknown value of the basket: verdicts, no amounts.
- **At risk:** what is lost if every held stock falls to its sell price. Unknown when none has one. Those without, and those already under it, are left out and named: how far they still fall is not known.

## Finding stocks

One button. `local/finder.ts` runs a scan as a job, `business/ranking.ts` scores and makes the shortlist.

```mermaid
flowchart LR
    bio["Bio, strategy, names of what is held"] -->|Claude| angles["2 to 4 searches"]
    angles --> read["Screen every market; figures and 2 years of prices, up to 250"]
    angles -->|Claude| ideas["Up to 8 companies that these miss, looked up in the markets"] --> read
    own["The basket's own stocks"] --> score
    read --> score["Score all together"] --> best["Best of each search, in turns"]
    best --> belongs["Claude takes out what the bio doesn't ask for"] --> short["Shortlist"]
    short --> check["Claude checks each once on the web, and what is held: findings and prices"]
    check --> compare["Claude compares them: the share of each"] --> cases["Cases saved, picks followed"]
```

- **Searches** (`advisor/rules.ts`, `Angle`): Claude turns bio and strategy into a few, each another way to be right for the basket, used in every market. When fewer than 3 companies pass for each stock
  wanted, it is asked to widen them, at most twice; one that can't be used is left out when another works. One is for fast growing sales without a filter on profit or multiples, unless the bio or strategy rules it out. They are kept while bio, strategy, markets and holdings stay the same.
  The user can set their own, one search (`from_bio` false).
- **Claude's ideas** (`advisor/ideas.ts`; the user's choice, 31 December 2026): what a screener can't see, such as a changed business or a spin-off. Each needs a link. Code takes the symbol only when the name
  agrees (`listing`), as one from memory may be another company's, and says why one was left out. From there an idea is one more search, "Claude's idea": it takes turns with the others on the shortlist, needs a score, and
  is checked by a question that doesn't know whose idea it was. When the question fails, the scan goes on and says so.
- **Markets:** a market cap in a filter is in the basket's currency and converted. A company listed in several is read once, known by its name (`plain`): the home market first, then the
  US. The least turnover is of the market that is bought in.
- **Read:** an equal part of the 250 for each search and market, the largest first; what one leaves goes to the others. A score is a rank among comparable stocks, so it needs all of
  these, not only the few that go on.
- **The basket's own stocks**, held or followed, are read and scored too, past the searches. Sold ones come back only through a search.
- **Can't be bought:** no price, under half a year of prices (a newer trend is scored by its 6 months alone), too little traded. Results that are near are Claude's to judge.
- **No chance to rise within months** (`stuck`), new stocks only: it moves under 13% a year over the last 3 months, asleep or held still by a takeover; or the price, last quarter's sales and
  the profit estimates all point down. One sign up keeps it, one that is unknown too, and Claude's ideas are spared the second rule: their reason isn't in the figures yet.
- **Score:** value, quality, growth and trend, each 0 to 100: the share of comparable stocks that this one beats. The first three within the sector (with 8 or more known there),
  trend among all, without the last month. Each counts as the strategy says. A loss is the worst value, not an unknown one; a score that counts with under half of its figures is unknown,
  and then the stock is not picked. The score only decides which stocks Claude looks at.
- **What belongs** (`advisor/belongs.ts`): Claude sees name, industry and business of the best 30, 15 in one question. When this fails, the scan goes on and says so.
- **Shortlist:** 1.5 times the free places, 6 to 20 stocks, a third of them in one sector at most, none that moves with something held or before it (correlation over 0.8).
  Beside the searches, three more lists take turns whatever the score (`RISING`): the fastest growing sales, the profit estimates raised most, and the best trend. A company that grows fast at a loss scores badly on value and quality, and would never come first. A list is left out when the strategy doesn't use growth, or trend.
- **Checks:** each stock once, 8 at a time: what could lift it more than the indexes, does something speak against buying, is it hyped, or cheap because its business is being worn away (`advisor/opinion.ts`), or does the reason in the notes of the buys still stand (`advisor/holding.ts`)? Both set the
  prices and the day (`advisor/levels.ts`). One stock can be checked again alone, in under a minute; that keeps its share.
- **Comparison** (`advisor/comparison.ts`): one question over all of them, without web search, says how much of the basket each deserves, 0 for no place. When it fails, a new stock waits
  without a share and a held one keeps the one it had. It also says what a stock adds, which share a risk and what looks stronger: shown on the row of each (`ofOne`), from the last scan or analysis.
- **Picks** are put into the basket and followed. A later scan takes out what an earlier one put there and it no longer picks, unless it was bought or the user set its prices.
- **What Claude hears:** names, figures, scores, limits, the strategy, the notes of the buys, the prices it set before. Never quantity, cost, growth or amounts.
- **Neither the score nor Claude's judgement has been tested on past data**, and the page says so. Claude's can't be: a model may remember how the past turned out. Every scan and case is saved, to
  judge them later (`plan.md`).
- **Time:** 3 minutes 15 seconds for 251 companies in three markets and 15 checks, at effort `medium` (one scan, 29 December 2026): reading 40 s, checks 2 minutes.
- **The command that runs Claude** is written on the Settings page; `local/claude.ts` adds the arguments that leave it web search and nothing else. It names its provider: `claude-personal` alone uses the one that was used last, and on 29 December 2026 that was not Anthropic.

## Where the figures come from

Yahoo is only a source. It is no official API: it may break, lack a market or put figures behind a paywall. So `local/sources.ts` says for each market who answers, and the rest of the app names no source.

| Kind | Gives | Today |
|---|---|---|
| `screener` | Stocks that pass a search; every stock of a market | Yahoo, all markets |
| `fundamentals` | The figures of a company | Yahoo, all markets |
| `history` | Two years of adjusted closes and the money traded, for a scan | Yahoo, all markets |
| `rate`, `indexCloses` | Exchange rates, how much an index moves | Yahoo, for no single market |
| Prices of what is in a basket | Each stock's own script, not `sources.ts` | The Yahoo template, until the user changes it |

- **Another source** is a file like `yahoo.ts` and a changed line in `SOURCES`. It speaks the app's names: the fields of `FIELDS`, the figures of `ranking.ts`, percent, null for unknown.
- **Symbols are the app's own** (`marketSymbol`: RELIANCE.NS, VOD.L, AAPL), as baskets and saved scans have them. They are the same as Yahoo's, so nothing is translated today; a source with others does it in its own file.
- **Still Yahoo's:** the symbols of indexes, saved in baskets, and the names of sectors and industries. Changing them would change saved data for no gain while there is one source.
- **No setting, and no change of source by itself.** Two sources work out the same figure differently, which would move scores without anything having changed at the companies.
- **A source that stops giving something is noticed** (`lost` in `ranking.ts`, `missing` in `finder.ts`). A scan is compared, market by market, with the last one that lacked nothing, over the companies that both read.
  A figure is gone when at least half of 5 or more companies that had it lack it now. The page then says so, at every scan until it is back. When a price, the money traded or a score that counts is gone,
  the scan stops and changes nothing: it would take out earlier picks for no reason. It stops too when most companies of one market can't be read.
  Not noticed: a first scan, one whose searches find other companies than before, and an analysis or a check of one stock.

## Analyzing a basket

"Analyze" under "What to do" (`analyze` in `local/finder.ts`): is what is there still right? Find stocks asks what else could be bought, and has to check what is held too, to compare. So What to do shows what Claude said of the whole in whichever ran last (`onTheWhole`), and the Find stocks tab shows only what was not held.

- What is held and followed is read, checked and compared as in a scan, and the cases are saved. **It adds no stock and takes none out.** It runs only when the user asks, and after 7 days the page says that it is old.
- **Scores** need companies to rank among, so today's figures are compared with those that the last scan read. The page gives its day. Without a scan the scores are unknown. The check of one stock does the same.
- **When no stock could be checked** (Claude's limit is reached), an analysis or a scan saves nothing and says why. When only the comparison fails, the checks are kept and so is the last view of the whole.
- Saved in its own table (`analyses`), so that the last scan stays what the scores are compared with. Cases are read again before they are saved: prices that the user set meanwhile win.

## Settings and the list of stocks

- **Markets and indexes belong to the basket.** What a new one starts with, and the indexes offered first, are in `local/markets.ts`. Any other symbol is tried before it is saved.
  The prices of an index are kept under its symbol and the basket's currency, so each one brings its own history and they never mix.
  A basket has 0 to 5 (`indexes` of the basket). The chart has every day on which one of them has a close; without any, the days of the stocks.
- `local/stocks.ts`: every stock of a market with its name, for suggestions while typing. Read from the market's screener (`sources.ts`; 5 to 10 seconds) once a week, kept in the database.
- **The pages are about stocks only.** A stock is chosen from that list and gets the Yahoo script by itself. Another script can be set under "Edit" on the stock's page. A buy of a stock that is
  not in the basket adds it in the same save.

## Claude's tools

`mcp/server.js` (`.mcp.json`) gives Claude Code the tools in `mcp/tools.js`. Each is one question to **the open page**, answered by the same routes as the pages
(`web/src/local/bridge.ts`), so the rules and figures are the same.

- **Both ends prove that they know a code** (`mcp/.token`, made at the first start, put in the page's Settings once): a price script may use the network, and could play the page or Claude.
- **The port (47616) is taken by the first question and given back 2 minutes after the last,** so that a session that only develops keeps no other from the baskets. Two at the same time can't.
- **The page looks for it every 3 seconds,** by the clock of a worker: the browser slows down the timers of a page behind the terminal. A question waits 20 seconds for the page.
- One tab answers, and a second browser never takes its place. Settings, backups and logs are not for Claude.

The skills in `.claude/skills/` say what to do with them: `basket-find`, `basket-record`, `basket-review`.
A new tool is a route in `web/src/local/routes.ts` and an entry in `mcp/tools.js`.

"Claude in terminal" in the sidebar (`openTerminal` in `web/src/local/claude.ts`) asks the `wealth-runner` repo's service on `127.0.0.1:8771` to open a terminal in this folder with the command from Settings and no
task: for what no page does. What has a page is asked there and shown there, never in a terminal or a chat.

## Alerts

While the page is open, `local/watch.ts` looks after each refresh of the prices, every 30 minutes, at the baskets that are due: while one of their markets is open (`hours` in `local/markets.ts`), and once from 30
minutes after a close, later when the page was closed then. `business/alerts.ts` says what is new. Holidays are not known, and a look on one does no harm.

- **No page of their own** (the user's choice, 31 December 2026): "What to do" shows the day of the newest alert on each line (`now` in `business/today.ts`), and news that could not be read. Those that are over stay
  saved but are not shown.
- **What gives an alert** is a line under "To do" (`plan.ts`), by its causes (`Line.causes`), whose names stay the same while the words change. "Not checked yet", a check that failed and a stock
  without any price are shown under "To do" but have no cause: nothing happened to the stock.
- **One alert for each stock and cause until the cause is over.** One that comes back on the same day is the same alert, so a price that goes to and fro over a line is told once a day at most.
- **News** (`local/news.ts`, `advisor/news.ts`): Claude looks for each held stock when the user presses "Read the news" (the user's choice, 30 December 2026). The page names the stocks whose news of today was not read.
  It says "nothing" unless something new touches the reason for holding it. Otherwise the verdict in the case changes, and the basket is looked at for alerts at once. The prices to act at, the day and the
  share stay: set again every day, a sell price would go down with the stock. A doubt from the news is a cause of its own for each day, so it is told beside an older doubt. One that failed
  3 times on a day is an alert. Every answer is kept (table `news`).
- **No price to act on** sets off nothing and ends nothing. Nor does a basket without a known value.
- **What came and went while the page was closed is not told:** an alert is about what to do now.
- **A watcher that stopped must be noticed:** "What to do" shows the last look, and says when one is overdue, as the Dashboard does. Prices of a held stock that could not be read for a day, or that are older than 5 days, are
  an alert. Nothing is told while the page is closed.
- **A notification of the Mac** (`local/notify.ts`) shows a new alert to sell or of a price under the sell price, when the user allowed it under "What to do". No other cause: too many get ignored. The permission is of the origin, so Wealth Atlas has it too.

## Wealth Atlas

The page gives each new unit price to the `wealth-runner` (`web/src/local/unitPrices.ts`), which keeps the last one and answers also when the page is closed:
`GET /store/unit-price/<basket>` gives `{"at": …, "value": {"price": 112.4, "currency": "INR", "as_of": "2026-12-29"}}`, without the code only to the guests of its settings. The Wealth Atlas asset is market-priced, with units recorded and this value script:

```js
exports.getValue = async function () {
  const r = await fetch('http://127.0.0.1:8771/store/unit-price/1');
  if (!r.ok) throw new Error('Stock Baskets has no price');
  return (await r.json()).value.price;
};
```

No price yet is an error (404), so Wealth Atlas keeps the value it has. When the price becomes unknown, the last known one stays, with its day. What is not tested yet: `docs/bugs.md`.
