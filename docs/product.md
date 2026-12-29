# Product

Agreed with the user on 29 December 2026, except what is marked **(proposed)**: Claude's call, open to change.

## Why

The user's wealth is mostly in low-risk, slow-growing holdings (large-cap mutual funds). This app is for a riskier part that may grow
faster, held for the short term: longer than a day, shorter than a long-term investment. How much goes in depends on what the user has at the time: there is no fixed share.

It is a separate app because these stocks need their own analysis and attention: something must watch them and say when to
buy or sell. Wealth Atlas is for long-term wealth and shouldn't see the stocks inside.

The product idea is [smallcase](https://www.smallcase.com/): named baskets of stocks with a reason, a growth figure and a history of changes.
Here the user is the manager, helped by code and Claude.

## The user

One person, UK resident, expert in finance, software and data. Buys and sells by hand at their own broker. Runs the app on a MacBook that
is almost always on, but can be offline for 20-30 minutes.

## A basket

| Part | What it is |
|---|---|
| Name | "Export manufacturers" |
| Country | India or US. It sets the exchange and the index to compare with |
| Currency | Follows from the country (INR, USD) **(proposed: not a separate choice)** |
| Goal | Plain words: what it is after, how long to hold, what to avoid. This replaces a fixed "theme" **(proposed)** |
| Stocks | Quantity, cost, value, growth, share of the basket |
| Growth | Of the basket and each stock, next to the country's index over the same time |
| Changelog | Every buy, sell, change of goal, and why |

Example of a goal: *"Mid-size Indian manufacturers winning export orders. Hold 2 to 6 months. No company with more debt than equity."*
A theme is only a label. A goal is something Claude can follow, turn into screener filters, and check each stock against later.
Editing it adds to the changelog and never rewrites the past.

**Each stock** gets three things when it is bought **(proposed)**: the reason to own it, what would make you sell (a price, an event, or both), and a review date.
Alerts check against these.

## What the app does

1. **Baskets**: create them, record buys and sells made at the broker, see growth and the changelog.
2. **Watching**: check prices, news, results dates and holding time in the background, and send an alert to the phone when it is time to look at a sale or a purchase.
3. **Finding**: a screener on P/E, debt, profit growth, price trend and so on, then Claude researches the shortlist against the basket's goal and proposes
   buy, sell or hold, with reasons. The user decides.
4. **Timing**: when to buy, from more advanced logic, news and seasons. Shown as information until it passes a test on past data.

## The link with Wealth Atlas

Wealth Atlas holds **one asset per basket**, like a mutual fund, and nothing about its stocks.

**(proposed)** So a basket has a **unit price**, starting at 100. New money buys units at today's unit price and withdrawn money sells them. Swapping one stock for
another changes neither, so growth isn't distorted by money going in or out. Wealth Atlas stores the units and reads the unit price with its value script.

## Success, and what would be a failure

- **Success:** the baskets together beat simply buying the country's index, after costs. The app shows this plainly, whichever way it goes.
- **Failure:** so many alerts that they get ignored; a wrong growth figure; a sell signal nobody saw; more time spent on the app than on the investing.

## Not building

Broker connections or automatic orders. Trading within the day. Borrowing, short selling, options. Other users. Tax reports. A phone app (alerts reach the phone, the app is on the Mac).

## Open questions for the user

None of these blocks phase 1.

1. **Which broker for Indian shares?** Whether a UK resident can buy them directly, by which account, and at what cost and tax has not been checked.
2. **How long is "short term"?** The plan assumes a few weeks to about six months.
