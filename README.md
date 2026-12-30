# Stock Baskets

Build and watch baskets of stocks held for weeks to months. You buy and sell at your own broker and record it here; the app shows
growth against an index and what each stock contributed. For each basket Claude finds stocks by your strategy, with prices to buy and sell at, and the app says every day what to do. What is new to do can come to your phone. Next: [docs/plan.md](docs/plan.md).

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

Open <http://127.0.0.1:8772>, the version without a server (`docs/no-backend.md`): Claude works with its baskets. Start `claude` in this folder and allow the `baskets` MCP server.
Once in each browser: `pbcopy < mcp/.token`, then paste it in Settings, Claude Code. In a new clone, run `pnpm --dir mcp install` first. Or press "Discuss with Claude" on a basket, which opens it for you
(needs `../wealth-runner/install.sh` once). Then ask in your own words:

- "Find stocks for my exporters basket" (`basket-find`)
- "I bought 40 RELIANCE at 1,221 today" (`basket-record`)
- "What drove the growth, and should I sell anything?" (`basket-review`)

## Buy in several markets

Under "Edit", choose where a basket buys (London, US, Germany, India) and what it is compared with: up to 5 indexes, stocks or funds, or none. Prices are converted to the basket's
currency. For a stock from another market, record the total that your broker shows.

## Run a basket

1. Write a bio: what it is after.
2. Under "Strategy", write how it decides, or let Claude draft it from the bio, and set your limits. Switch on parts of a share if your broker sells them.
3. "Find stocks", in some minutes. Its picks are then followed under "What to do".
4. Open "What to do" once a day or less. "To do" says what to sell, trim, look at and buy, with amounts. Trade at your broker and record it from there. Write why, without amounts: each check asks whether that reason still stands.
5. When a stock says "Look closer", a price or its review day was reached or something is unclear: read why, and "Ask Claude again" for today's news.

On a stock's page, "Set the prices myself" replaces Claude's prices and share with yours.

**Which button?** "Analyze" under "What to do" is for what you hold and follow: every week or so, or after news. "Find stocks" is for new ones: when you have cash, sold something or changed the strategy.
The command that runs Claude, its model and effort are under Settings, where "Save and try Claude" shows whether it works.

## Get alerts on your phone

1. Settings, "Turn on alerts".
2. Install the ntfy app on the phone and subscribe to the topic shown there. Keep its name to yourself: anyone who has it can read the messages.
3. "Send a test".

Alerts come while the markets of a basket are open and the Mac is awake. Before the market of a stock you hold opens, Claude also reads its news, which uses some of your Claude limit every day. The Alerts page lists all of them.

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
