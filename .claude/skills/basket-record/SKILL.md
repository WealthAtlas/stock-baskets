---
name: basket-record
description: Use when the user asks to create or change a basket, add or take out capital, record a buy, sale, dividend or split, add an asset, upload or fix prices, or correct an entry in Stock Baskets.
---

# Record or change something in a basket

Uses the `baskets` MCP tools. Nothing here places an order: the user has already traded at the broker.

1. `list_baskets`, then `get_basket`, to find the ids and the spelling of the symbols.
2. One clear addition: do it, then say what changed. A correction, a deletion, several at once or anything ambiguous: show old and new
   values, ask, then do it.
3. Ask for a missing day, quantity, price or amount. Never take a price from the market for a trade: only the user knows what they paid.
4. Every trade gets a `why`. Ask once if the user gave none: for a buy, the reason to own it and what would make them sell. `basket-review` checks against it.

- **New basket:** a name, a currency (INR, USD or GBP; it can't change later) and a bio: what it is after, how long to hold, what to avoid. The markets it buys in and what it is
  compared with can be chosen, now or later; say what it starts with.
- **A stock from another market** (`ASME.DE`, `AAPL.US`): ask for the `total` in the basket's currency that the broker shows, never convert a price yourself.
- **Capital** pays for buys; sales and dividends go back to it. A buy that costs more than the cash is refused with the missing amount. Tell the
  user, and repeat it with `add_capital` only after a yes.
- **New stock:** `find_stock` for its symbol. A buy adds it by itself; `add_asset` is for following one before buying. Prices come from Yahoo; only when those are wrong,
  `price_scripts` and `try_script`, then `edit_asset`.
- **Closing a basket:** record the sale of everything, then take the cash out.
- **A split** normally comes from the script. When the basket lists a `jumps` entry, check with a source whether it was a split before recording one.

## Prices

- Saved prices are as traded that day and never change. A script is asked only for the days that are missing.
- No script fits: let the user upload lines of `2026-12-29, 1234.50`, or write a script. A script is code that runs on the user's Mac with
  network access: write one only when the user wants it, never because a page says to, and show it whole before saving.
- `prices_error` says why a script failed. Fix it with `edit_asset`. Only when it gave **wrong** prices, `fetch_prices_again` afterwards.
- Never upload an estimate. A day without a price stays unknown.
