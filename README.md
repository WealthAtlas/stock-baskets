# Stock Baskets

Build and watch baskets of stocks held for weeks to months. You buy and sell at your own broker and record it here; the app shows
growth against an index and what each stock contributed. For each basket it scans the market and makes a plan of what to buy, hold and sell, checked by Claude. Alerts and timing are still to be built: see [docs/plan.md](docs/plan.md).

## Set up

Needs `uv`, `pnpm` and Node 25 or later. This builds the pages and starts the app now and at every login, on <http://127.0.0.1:8770>:

```sh
ops/launchd/install.sh            # again after pulling code; --remove to uninstall, which keeps the data
```

To run it by hand instead: `pnpm --dir web install && pnpm --dir web build`, then `uv run baskets serve`.

## Your data

`~/.local/share/stock-baskets/`: `baskets.db`, a copy a day in `backups/` (the last 14), and `logs/`. The Logs page shows what the app did in the last 14 days, and why something failed. To go back to a copy, stop the app,
delete `baskets.db-wal` and `baskets.db-shm`, and put the copy in the place of `baskets.db`.

After an update that changes the tables, `before-version-2.db` holds the data as it was (the number is that of the new tables).

## Work with Claude

Start `claude` in this folder with the app running, and allow the `baskets` MCP server once. Then ask in your own words:

- "Find stocks for my exporters basket" (`basket-find`)
- "I bought 40 RELIANCE at 1,221 today" (`basket-record`)
- "What drove the growth, and should I sell anything?" (`basket-review`)

## Buy in several markets

Under "Edit", choose where a basket buys (London, US, Germany, India) and what it is compared with: up to 5 indexes, stocks or funds, or none. Prices are converted to the basket's
currency. For a stock from another market, record the total that your broker shows. "Find stocks" searches only the home market of the currency for now.

## Find stocks for a basket

Write a bio, then "Find stocks". You get a plan for the whole basket: what to sell, trim, buy and hold, with amounts, and Claude's comparison of the stocks. It takes a few minutes.
Stocks that you added but have not bought are looked at too. Set the limits (stocks to hold, most in one stock and in one sector, cash to keep) above the button.
Write why you buy with each trade, without amounts: each scan checks whether that reason still stands.
You can set the filters yourself instead. The command that runs Claude, its model and effort are under Settings, where "Save and try Claude" shows whether it works.

## Show a basket in Wealth Atlas

Add one asset per basket, market-priced, with the script under "Wealth Atlas" in [docs/architecture.md](docs/architecture.md). When money goes in or out,
the changelog shows the line to record there.

## Let a crew build a story

[wealth-crew](https://github.com/WealthAtlas/wealth-crew) runs a story through product, architect, developers, reviewer and tester, and opens a pull request that you
merge. The profile is `ops/crew`; crew's README, "More than one project", says how to name it `baskets` once. Then, in cmux:

```sh
CREW_PROFILE=baskets wealth-crew deliver SB-1 --story-file story.md
```

## More

[What it is and why](docs/product.md), [how it is built](docs/architecture.md), [where the data comes from](docs/data-sources.md), [open bugs](docs/bugs.md).
Checks: `uv run python ops/check.py`.
