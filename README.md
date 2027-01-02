# Stock Baskets

Build and watch baskets of stocks held for weeks to months. You buy and sell at your own broker and record it here; the app shows
growth against an index and what each stock contributed. For each basket Claude finds stocks by your strategy, with prices to buy and sell at, and the app says every day what to do. What is new is marked. Next: [docs/plan.md](docs/plan.md).

## Set up

The app is at <https://wealthatlas.github.io/stock-baskets/>. On the Mac it needs `pnpm`, Node 25 or later, and [wealth-runner](https://github.com/WealthAtlas/wealth-runner) cloned beside this repo:

```sh
pnpm --dir mcp install                             # for Claude Code
../wealth-runner/install.sh                        # once: it does what a page can't
```

Once in each browser, `pbcopy < ~/Library/Application\ Support/wealth-runner/code` and paste it in Settings → Runner. It lets the page run things on this Mac: give it to nothing else.

Chrome may ask once to let the site reach this computer: allow it. On the Mac use always the same browser: the data is in it. Keep the tab open for prices, alerts and backups; what was missed is caught up when you open it.

## On another device

1. On the device with the runner: Settings → Sync, First device. Choose a passphrase, turn it on, and copy the key ID.
2. On the other, such as a phone: open the same address, Settings → Sync, Another device. Give the key ID and the passphrase. It is not the key of Wealth Atlas.

A device without a runner shows the baskets and records trades, money and notes. Prices there are those that the one with the runner sent last, at least once a day while its page is open. Scans, checks and the first buy of a new stock need the runner.
If both have changed at once, both ask which copy to keep; the changes of the other are lost.

## Your data

It is in this browser. A backup is written to `~/Library/Application Support/wealth-runner/backups/stock-baskets/` within a minute of each change: the last 10, and the last of each of 30 days.
An empty browser offers the last one, and Settings can bring it back. For an older one, import its file under Settings → Backup. What a restore, a file or the cloud replaced is in the folder `replaced` there. The Logs page shows what the app did
since the page was loaded, and why something failed. Logs are not saved: keep the page open to catch a problem.

## Work with Claude

Once in each browser: `pbcopy < mcp/.token` (the file is made when Claude Code first starts here), then paste it in Settings → Claude. With the page open, start `claude` in this folder and
allow the `baskets` MCP server, or press "Claude in terminal" in the sidebar. Then ask in your own words:

- "Find stocks for my exporters basket" (`basket-find`)
- "I bought 40 RELIANCE at 1,221 today" (`basket-record`)
- "What drove the growth, and should I sell anything?" (`basket-review`)

## Buy in several markets

Under "Edit", choose where a basket buys (London, US, Germany, India) and what it is compared with: up to 5 indexes, stocks or funds, or none. Prices are converted to the basket's
currency. For a stock from another market, record the total that your broker shows.

## Run a basket

1. Write a bio: what it is after, and how much you could stand to lose in it. Claude aims for the highest return that this allows; when the bio doesn't say, it takes a moderate risk.
2. Under "Strategy", write how it decides, or let Claude draft it from the bio, and set your limits. Switch on parts of a share if your broker sells them.
3. "Find stocks", in some minutes. Its picks are then followed under "What to do".
4. Open "What to do" once a day or less. A buy needs a check of the last 14 days: "Analyze" renews them all. "To do" says what to sell, trim, look at and buy, with amounts. Trade at your broker and record it from there. Write why, without amounts: each check asks whether that reason still stands.
5. When a stock says "Look closer", a price or its review day was reached or something is unclear: read why, and "Ask Claude again" for today's news.

On a stock's page, "Set the prices myself" replaces Claude's prices and share with yours.

**Which button?** "Analyze" under "What to do" is for what you hold and follow: every week or so, or after news. Its answers are on the row of each stock. "Find stocks" is for new ones: when you have cash, sold something or changed the strategy.
The command that runs Claude, its model and effort are under Settings → Claude, where "Save and test" shows whether it works.

## What is new

While the page is open and the markets of a basket are too, the app looks every 30 minutes for what is new to do. "What to do" of that basket says since when each line is there, and the Dashboard how many there are. "Allow notifications" under the list, once in this browser, also shows a sale and a stock under its sell price as a notification of the Mac. "Read the news" under "What to do" has Claude look for
news of what you hold.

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
Checks: `node ops/check.mjs`.
