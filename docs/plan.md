# Plan

**Status: approved by the user on 29 December 2026. Phase 1 is built except task 6: the app still has to be installed and tried with Wealth Atlas.** Read `product.md` and `architecture.md` first.

Four phases, each useful by itself. Phase 1 is planned in full. Plan each later one when the one before it is in use, because using it will change what is wanted.

| Phase | The user can |
|---|---|
| 1. Baskets | Create baskets, record trades, see growth against the index, and see each basket in Wealth Atlas |
| 2. Alerts | Get a phone alert when a stock needs a decision |
| 3. Finding | Screen the market and get Claude's buy, sell or hold with reasons |
| 4. Timing | See signals on when to buy, each with its test result |

## Phase 1: baskets

Build the tasks in order; 5 and 6 can swap.

### [x] 1. Project and checks

`pyproject.toml` (package `baskets`, command `baskets`), `src/baskets/{business,advisor,technical}/`, `ops/check.py`, `.claude/settings.json`, `tests/test_architecture.py`.

**Done when** `uv run python ops/check.py` passes, and an `import yfinance` put in `business/` for a try makes it fail.

### [x] 2. Growth: `src/baskets/business/growth.py`

```python
Kind = Literal["money_in", "money_out", "buy", "sell", "dividend", "split"]
Closes = Mapping[str, Mapping[date, float]]   # symbol -> day -> close, adjusted for splits, not for dividends

@dataclass(frozen=True)
class Event:
    id: int; day: date; kind: Kind; amount: float = 0     # amount: total in the basket's currency, fees included
    symbol: str = ""; quantity: float = 0; note: str = "" # quantity of a split = its ratio (2 for 2-for-1)

@dataclass(frozen=True)
class Point:
    day: date; value: float | None; units: float; unit_price: float | None

@dataclass(frozen=True)
class Position:
    symbol: str; quantity: float; cost: float; value: float | None; growth: float | None; price_day: date | None

def cash(events: Sequence[Event]) -> float
def history(events: Sequence[Event], closes: Closes, days: Sequence[date]) -> list[Point]
def positions(events: Sequence[Event], closes: Closes, today: date) -> list[Position]
```

`cost` is the average cost of what is still held. **Tests** (`tests/test_growth.py`):

| Case | Expect |
|---|---|
| 1,000 in, buy 10 at 100, close 100, then 110 | 10 units; unit price 100, then 110 |
| Then 1,100 more in at 110 | 20 units, unit price still 110 |
| Sell all at the close, buy another stock with it | Units and unit price unchanged |
| Take out 1,100 at 110 from 20 units | 10 units, unit price still 110 |
| 10 bought at 100, 2-for-1 split, closes 50 before and 50 after | 20 held; unit price 100 on both days |
| 50 dividend on 10 units worth 1,000 | Value 1,050, unit price 105 |
| Everything withdrawn, then new money | Units start again at the last unit price, no division by zero |
| No close on a holiday | Last close used, `price_day` says which |
| A held stock with no close at all | Value and unit price `None`, not 0 |

### [x] 3. Storage: `src/baskets/technical/store.py`

SQLite with tables `baskets` (name, country, goal), `events`, `stocks` (reason, sell condition, sell below, sell above, review date), `goals` (every past version), `closes`.

- `record_buy(basket_id, day, symbol, quantity, amount, note)` adds the missing cash as `money_in` in the same transaction.
- Refused, with a reason: selling more than is held, taking out more than the cash, a day in the future, a quantity or amount of 0 or less. An edit or deletion that would make a later event impossible is refused too.
- One backup copy a day in the data folder, the last 14 kept.

**Tests:** a buy of 500 with 200 cash adds `money_in` 300; a failure halfway saves neither; each refusal; deleting a buy whose shares were sold later is refused.

### [x] 4. Prices: `src/baskets/technical/yahoo.py`, `configs/countries/{in,us}.yaml`

A country's file has its currency, timezone, Yahoo suffix and index (`.NS` and `^CRSLDX`; none and `^GSPC`).

```python
def closes(symbols: list[str], since: date) -> dict[str, dict[date, float]]
def splits(symbol: str, since: date) -> list[tuple[date, float]]
def lookup(symbol: str) -> Company | None    # name, currency, sector; None if Yahoo doesn't know it
```

A split is saved once per stock and date. If Yahoo fails, the saved closes stay and the page says how old they are.

**Tests** use saved answers, never the network. **By hand:** check a stock with a known split, and that closes are not adjusted for dividends.

### [x] 5. Server and pages

Routes in `technical/server.py`: list, create and edit baskets; add, edit and delete events; look up a stock; `unit-price`. Two pages:

```
Baskets                                                     [New basket]
  Export manufacturers   India   INR 1,24,300   +14.2%   Nifty 500 +9.1%
  AI infrastructure      US      $2,150          -3.0%   S&P 500  +1.2%

Export manufacturers    +14.2%    Nifty 500 +9.1%      [Record a buy] [Sell]
  Goal: Mid-size Indian manufacturers winning export orders...      [Edit]
  (chart: unit price against the index, both starting at 100)
  Stock   Share   Quantity   Cost    Value   Growth   Why      Review
  ABC      11%          40   4,000   4,880   +22%     ...      14 Mar
  Cash      6%
  Changelog
  29 Dec   Bought 40 ABC at 100. Export orders doubled
```

Recording a buy asks for the day, stock, quantity, price and fees, and for a new stock also the reason, sell condition and review date.
Any money in or out also shows the line to type into Wealth Atlas: "Buy 12.4 units, INR 1,240".

**Done when** the whole path works in a browser with a real Indian and a real US stock, in light and dark.

### [ ] 6. Start at login, and Wealth Atlas

`ops/launchd/`, then one basket as an asset in Wealth Atlas with the script in `architecture.md`.

**Done when** the value matches in both apps, the app is back after a restart of the Mac, and it is known what the phone shows when its script can't reach the Mac. If the phone shows an error, the
way out is to enter the value by hand or to change Wealth Atlas: ask the user.

## Phase 2: alerts

Watcher, the rules in `architecture.md`, ntfy, an alerts page, the watch list with buy prices, headlines judged by Claude. Decide first: which news source per country, and how often Claude may be asked.
Must be tested: a missing price sets off nothing; a split doesn't look like a crash; the same cause alerts once; a failed send is sent again; a gap is caught up.

## Phase 3: finding

1. Nightly figures for the Nifty 500, then for US stocks (their list is still to be found).
2. Claude turns the basket's goal into filters. The user sees and edits them.
3. Claude researches the shortlist: the business, results, news, and what could go wrong, then buy, sell or hold with a reason, sell condition and review date.
4. **Every proposal is saved, the rejected ones too, and later compared with the index.** This is how to find out whether Claude's advice is worth following. It can only be judged on days after
   the advice: a model may remember how past ones turned out.

## Phase 4: timing

Trend, seasons, reaction to news. Each is tested on the NSE daily files, delisted companies included, after costs, with the last part of the period kept aside, and the number of variants tried written down.
Wealth Atlas's own test found that picking funds by past returns failed in 7 of 9 categories (`../wealth-atlas/mcp/backtest.js`), so expect many to fail. One that fails is not shown.
