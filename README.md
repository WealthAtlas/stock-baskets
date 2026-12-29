# Stock Baskets

Build and watch baskets of stocks held for weeks to months. You buy and sell at your own broker and record it here; the app shows
growth against the country's index. Alerts, finding stocks and timing are still to be built: see [docs/plan.md](docs/plan.md).

## Set up

Needs `uv` and `pnpm`. This builds the pages and starts the app now and at every login, on <http://127.0.0.1:8770>:

```sh
ops/launchd/install.sh            # again after pulling code; --remove to uninstall, which keeps the data
```

To run it by hand instead: `pnpm --dir web install && pnpm --dir web build`, then `uv run baskets serve`.

## Your data

`~/.local/share/stock-baskets/`: `baskets.db`, a copy a day in `backups/` (the last 14), and `logs/`. To go back to a copy, stop the app,
delete `baskets.db-wal` and `baskets.db-shm`, and put the copy in the place of `baskets.db`.

## Show a basket in Wealth Atlas

Add one asset per basket, market-priced, with the script under "Wealth Atlas" in [docs/architecture.md](docs/architecture.md). When money goes in or out,
the changelog shows the line to record there.

## More

[What it is and why](docs/product.md), [how it is built](docs/architecture.md), [where the data comes from](docs/data-sources.md).
Checks: `uv run python ops/check.py`.
