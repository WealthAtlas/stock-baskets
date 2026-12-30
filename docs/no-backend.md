# Design: Stock Baskets without its own backend

Status: **agreed on 30 December 2026. Steps 1 to 5 are built.** Until a scan with real answers of Claude is accepted there are two versions: the Python app on port 8770, and the new one on 8772 with a copy of the data. Claude Code already works with the new one. When all of it is built, `architecture.md` says how it is and this file goes.

Stock Baskets stays its own app and repo. It works like Wealth Atlas: the page holds the data and works out the figures, in the browser. The Python server goes.
What a page can't do is done by `wealth-runner` (it was `claude-launcher`), a small service on the Mac that knows nothing about baskets.

## What changes for the user

| | Today | After |
|---|---|---|
| Prices, alerts | Every 30 minutes, page open or not | While the page is open, and at once when it is opened |
| News of held stocks | By itself before the market opens | A button. The page says when today's was not done |
| Phone messages (ntfy) | Yes | Only while the page is open |
| Finding, analyzing, checking | The server runs it | The page runs it. Closed halfway, it goes on when opened again |
| Running parts | Python server and runner | The runner |
| Pages, figures, address | | The same |

## The parts

```mermaid
flowchart LR
    subgraph page["Stock Baskets, in the browser"]
      pages["web/src/pages"] --> api["api.ts"] --> logic["figures, scan, what to do now"]
      api --> db[("IndexedDB")]
    end
    logic --> runner["wealth-runner, on the Mac"]
    runner --> yahoo["Yahoo"]
    runner --> node["price script: Node with the network only"]
    runner --> cli["Claude CLI: web search only"]
    runner --> disk[("backups, unit prices")]
    WA["Wealth Atlas"] -->|"unit price; open a review"| runner
    CC["Claude Code: skills"] --> mcp["mcp/: tools"] <-->|"loopback socket"| page
```

- **The pages stay nearly as they are.** They get everything through `api.ts`, from 43 routes. Each route becomes a function in the page with the same name and the
  same answer. So the old server and the new code can be asked the same thing and compared, answer by answer.
- **`business/` and `advisor/` move to TypeScript** with the same split: figures take prices and answers as arguments and import neither the database nor the runner.
- **The database** is Dexie, as in Wealth Atlas, with the tables of `store.py`. It has no size limit that matters here, so scans, old cases and all prices stay.
- **Claude Code** reaches the open page through a small relay, copied from Wealth Atlas's `mcp/bridge` (about 300 lines), on its own port. The skills stay; the page has to be open.
- **One tab does the work** (`navigator.locks`), or two would fetch and ask Claude twice.

## The runner

On port 8771. **Each page has its own list of jobs.** How each works is in its repo, `docs/architecture.md`.

| Job | Does | Stock Baskets | Wealth Atlas |
|---|---|---|---|
| `/open` | Opens a terminal with Claude Code on a named task | Yes | Yes |
| `/yahoo` | Calls Yahoo's chart, summary, quote, screener or search address, with the session token. No other host | Yes | |
| `/script` | Runs a price script in its own Node process, network only, 2 minutes at most | Yes | |
| `/ask` | Runs the Claude CLI with web search as its only tool, and gives JSON back | Yes | |
| `/backup` | Writes the page's backup to a fixed folder. Keeps the last 10, and the last of each of 30 days | Yes | |
| `/unit-price` | Keeps the last unit price of each basket | Writes | Reads |
| The pages | Serves `web/dist-standalone` at `http://127.0.0.1:8772`, and at 8770, the address of today, from step 4 | | |

- **Why Wealth Atlas gets so little:** it runs the user's scripts in its page, so whatever it may ask, a bad script may too. Stock Baskets runs none in its page:
  its price scripts run in the runner. That is also why its questions to Claude can stay in this repo and be sent whole.
- **A price script can reach the runner** and pretend to be a page. Its worst is a Claude question or a junk backup. So: 8 questions at once, 100 an hour (a scan asks about
  25), a limit on the size of a backup, and no job that takes a path or a command.
- **`/ask` gives a job number**, and the page asks for the answer. A check takes minutes. An answer waits an hour, so a reload loses nothing.
- **`/unit-price` replaces the route that Wealth Atlas's value script reads.** It answers with its day also when the page is closed.

## The data is safe when

- **A backup is written** to disk within a minute of each change, once a day for the prices, and before each new version of the tables. This matters more than today: Chrome's storage is then the only other copy.
- `navigator.storage.persist()` asks Chrome not to clear it.
- **An empty database offers the last backup**, so a cleared browser is one click and not a loss.
- **The address stays `127.0.0.1:8770`.** A browser keeps data by address: under `localhost` or another port the page would be empty.

## What stays as it is

All rules in `CLAUDE.md` and `product.md`: growth from events, a past price never changes, unknown is never 0, the user's own prices win, Claude judges and code keeps it honest, Claude
hears no amounts, no orders. The traps in `data-sources.md` move with their tests.

## Order of work

The Python app stays until step 4 is accepted.

1. **Runner.** Built.
2. **Figures.** Built: `web/src/business/`, with its tests. `uv run python ops/compare.py` asks the Python code and the new code the same and compares every answer, for a copy of the real
   database and for random baskets; `--random 2000 --seed 7` for more and others. Meant to differ: an amount over a million in a message is written out (Python: 1.5e+06), and uploaded days are only read as 2026-12-29.
3. **Data and pages.** Built: `web/src/local/`, used by the pages when they are built with `pnpm --dir web build:standalone`.
   `uv run python ops/compare_routes.py` uses both versions in the same way and compares every answer: all pages of a copy of the real data, and random sessions with trades, corrections,
   mistakes and failing scripts. Meant to differ: a changed asset keeps its place in a list, and what can't be read is refused in other words.
   - **To bring your data over, also again later:** `uv run python ops/export.py`, then at the new address Settings, "Restore the last one". It replaces what is there.
   - Turn on phone alerts in one of the two only, or each cause comes twice.
4. **Claude.** Built: `web/src/advisor/`, and in `web/src/local/` the finder, news, Yahoo and `jobs.ts`, which runs what takes minutes. Every answer that a job got from outside is saved, so a
   page closed halfway starts the job from the top, with the same answers, and asks only for what is missing. After 6 hours it says to start it again.
   `ops/compare_routes.py --claude 8` compares it too, on a made-up market with made-up answers (`ops/made_up.py`): every question to Claude and every page after it, with the page closed in the middle.
   **Accepted when** the user has seen a scan with real answers (the week side by side was dropped on 30 December 2026). Then the new one takes over port 8770 and gets its data there from
   the last backup.
5. **Claude Code and Wealth Atlas.** Built: `mcp/` with `web/src/local/bridge.ts`, and `web/src/local/unitPrices.ts`. How they work: `architecture.md`.
6. **Remove Python:** `src/`, its tests, its service; rewrite `architecture.md`, the README, `ops/check.py` and the crew profile. The old database is kept as a file.

**What it costs:** about 2,000 lines of logic to port with care, and as many of the finder, prices, alerts and Yahoo, some of which the runner takes. The server, store and tools (2,200) become much
smaller. The 5,000 lines of pages mostly stay.

## Risks

| Risk | Answer |
|---|---|
| A wrong figure from the port | The old tests, and the comparison with the old server on real data |
| Losing trades with the browser's data | The backups above |
| Chrome puts an idle tab to sleep | Late prices and alerts, caught up when it is opened. The page shows when it last looked |
| Yahoo changes something | Only the runner knows its addresses, and saved prices stay |

## To decide

1. **On the Mac only, as today (recommended)**, or on the phone too? The phone needs a public address of its own and Wealth Atlas's encrypted sync, copied here. It can be added later: nothing above
   stands in its way, but only what fits in 280 KB can sync.
2. **Phone messages:** keep them for when the page is open (recommended, it is one call), or drop them.
