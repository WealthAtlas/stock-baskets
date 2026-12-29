# Plan

What to build next. Finished work is deleted from here: `architecture.md` says how it is, git how it came. Plan a phase when the one before it is in use, because
using it changes what is wanted.

| Phase | The user can | Status |
|---|---|---|
| 1. Baskets | Create baskets, record trades, see growth against the index, on a dashboard and per stock, and see each basket in Wealth Atlas | Built, except the try with Wealth Atlas |
| 2. Alerts | Get a phone alert when a stock needs a decision | |
| 3. Finding | Screen the market and get Claude's buy, sell or hold with reasons | Scans are built, see below |
| 4. Timing | See signals on when to buy, each with its test result | |

## Phase 1: what is left

[ ] **Wealth Atlas.** One basket as an asset in Wealth Atlas with the script in `architecture.md`.

**Done when** the value matches in both apps, the app is back after a restart of the Mac, and it is known what the phone shows when its script can't reach the Mac. If the phone shows an error, the
way out is to enter the value by hand or to change Wealth Atlas: ask the user.

## Phase 2: alerts

Watcher, the rules in `architecture.md`, ntfy, an alerts page, sell prices, review dates and the watch list with buy prices (each field with the alert that uses it), headlines judged by Claude. Decide first: which news source per country, and how often Claude may be asked.
Must be tested: a missing price sets off nothing; a split doesn't look like a crash; the same cause alerts once; a failed send is sent again; a gap is caught up.

## Phase 3: finding

Scans are built (`architecture.md`, "Finding stocks"). Left:

0. [ ] **Scan all markets of a basket**, each screened by itself, with prices, turnover and size converted. Leave US and UK companies out of the German list, judge turnover on the listing
   that is bought, allow part shares, and count the broker's fees and currency exchange (ask the user for their Revolut plan).
1. [ ] What is held gets the same daily: score, trend, a sell level from its own volatility, and Claude on its news. This is where phase 2 gets its alerts from.
2. [ ] **Every scan is saved, the rejected stocks too (done), and compared with the indexes after 1, 3 and 6 months (to build).** This is how to find out whether Claude's advice is worth following. It can only be judged on days after
   the advice: a model may remember how past ones turned out.

## Phase 4: timing

Trend, seasons, reaction to news. Each is tested on the NSE daily files, delisted companies included, after costs, with the last part of the period kept aside, and the number of variants tried written down.
Wealth Atlas's own test found that picking funds by past returns failed in 7 of 9 categories (`../wealth-atlas/mcp/backtest.js`), so expect many to fail. One that fails is not shown.
