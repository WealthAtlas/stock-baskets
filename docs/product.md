# Product

Agreed with the user on 29 December 2026 and changed by them the same day (currency instead of country, bio, capital, generic assets with price scripts), except what is marked **(proposed)**: Claude's call, open to change.

## Why

The user's wealth is mostly in low-risk, slow-growing holdings (large-cap mutual funds). This app is for a riskier part that may grow
faster, held for the short term: longer than a day, shorter than a long-term investment. The aim is the highest yearly return that each basket's bio allows by its risk, with no target to fill in: one may be extreme, with very high swings for very high returns (the user, 2 January 2027). How much goes in depends on what the user has at the time: there is no fixed share.

It is a separate app because these stocks need their own analysis and attention: something must watch them and say when to
buy or sell. Wealth Atlas is for long-term wealth and shouldn't see the stocks inside.

The product idea is [smallcase](https://www.smallcase.com/): named baskets of stocks with a reason, a growth figure and a history of changes.
Here the user is the manager, helped by code and Claude.

## The user

One person, UK resident, expert in finance, software and data. Buys and sells by hand at their own broker. Runs the app on a MacBook that
is almost always on, but can be offline for 20-30 minutes. On a device without a runner, such as the phone, the user looks at the baskets and records trades; prices, alerts and Claude come from the one with it (30 December 2026).

**What a device can do depends on whether it has a runner, not on whether it is a phone or a Mac** (the user, 31 December 2026): a Mac may have none, and a phone may get one later.

## A basket

| Part | What it is |
|---|---|
| Name | "Export manufacturers" |
| Currency | INR, USD or GBP: the money that is invested |
| Markets | Where it buys: any of London, the US, Germany and India, whatever its currency. Prices are converted. The user's ISA is at Revolut, in GBP, which buys ASML in Germany (`ASME`, seen in their app on 29 December 2026) |
| Indexes | What it is compared with, chosen for each basket: up to 5 listed indexes, stocks or funds, or none, converted to the basket's currency |
| Bio | Plain words: what it is after, how long to hold, what may be lost, what to avoid. This replaces a fixed "theme" |
| Strategy | How it decides, set for each basket: how valuation, quality, growth, trend and news are weighed, the yearly return to aim for, when to sell, and the limits. The user writes it, Claude can draft it |
| Capital | Money the user adds and takes out. Buys are paid from it; sales and dividends go back to it, to invest again or take out |
| Stocks | Chosen by name from the lists of its markets. Quantity, cost, value, growth, share of the basket |
| Growth | Of the basket, next to each of its indexes over the same time; of each asset; and how much each asset, sold ones too, contributed to it |
| Changelog | Every buy, sell, change of bio, and why |

Example of a bio: *"Mid-size Indian manufacturers winning export orders. Hold 2 to 6 months. No company with more debt than equity."*
A theme is only a label. A bio is something Claude can follow, turn into screener filters, and check each stock against later.
Editing it adds to the changelog and never rewrites the past.

**Why each trade was made** is written with the trade and stays in the changelog. A review checks the asset against it.

**When to act** is kept for each stock: a price to buy at, one to sell under, a target, a day to look again, what would prove it wrong, and its share of the basket. Claude sets them by
judgement, with no fixed formulas, and the user can set their own (the user's choice, 29 December 2026).

## What the app does

1. **Baskets**: create them, add capital and assets, record buys and sells made at the broker, see growth and the changelog.
2. **What to do now**: the first page of a basket says what to sell, trim, look at and buy today, with amounts and why, worked out from prices, news checks and limits. This is not for decisions within
   a day: a price that is reached asks for a look, with the news. Each line says since when it is there; there is no separate list of alerts, and none across baskets (the user's choice, 31 December 2026).
   What Claude says of a stock is on its row in the list, not in a chat or a text about all (the user's choice, 31 December 2026): its check, what the stock adds to the basket, which share a risk with it, what looks stronger. "Analyze" has Claude check and compare what is held and followed, only when the user asks, without searching for new stocks.
3. **Finding**: one click. Claude reads bio and strategy, sets a few searches and names companies that these miss, each with a source. The app looks those up and scores all in the markets of the basket, with its own stocks. Claude checks
   the best and what is held on the web, sets the prices to act at, and says how much of the basket each deserves. The app keeps the limits and turns it into amounts. The user decides, trades, and
   records it. From Claude Code the same can be read and discussed, with skills and MCP tools.
4. **Looking back**: whether the advice was worth following, on the days after it. To be built.

The app works with any broker: it asks only whether parts of a share can be bought.

## Prices

- Each stock has a JavaScript price script, as in Wealth Atlas, so the app depends on no single source. It is Yahoo's until the user changes it. The user can also upload prices.
- A price of a past day never changes: it is saved, and only missing days are asked for.

## The link with Wealth Atlas

Wealth Atlas holds **one asset per basket**, like a mutual fund, and nothing about its stocks.

**(proposed)** So a basket has a **unit price**, starting at 100. New money buys units at today's unit price and withdrawn money sells them. Swapping one stock for
another changes neither, so growth isn't distorted by money going in or out. Wealth Atlas stores the units and reads the unit price with its value script.

## Success, and what would be a failure

- **Success:** each basket beats simply buying any of its indexes, after costs. Each is shown by itself, never an average; a basket with none has no such test. Baskets are judged one by one, never as a total. The app shows this plainly, whichever way it goes.
- **Failure:** so many alerts that they get ignored; a wrong growth figure; a sell signal nobody saw; more time spent on the app than on the investing.

## Not building

Broker connections or automatic orders. Trading within the day. Borrowing, short selling, options. Other users. Tax reports. An app for the phone's own store, or alerts on the phone.

## Open questions for the user

None of these blocks phase 1.

1. **Which broker for Indian shares?** Whether a UK resident can buy them directly, by which account, and at what cost and tax has not been checked.
2. **How long is "short term"?** The plan assumes a few weeks to about six months.
