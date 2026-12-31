# How the pages look

`web/CLAUDE.md` loads this for any work in `web/`, and `web/eslint.config.mjs` enforces what a linter can see. The look is Wealth Atlas's, so that the two
apps read as one: its colours, type and glass are in `theme.ts`. The frame is `Layout.tsx`, the shared pieces are in `ui.tsx`, calls and formats in `api.ts`.

| To show | Use |
|---|---|
| Data | `usePoll`, drawn inside `Loaded` |
| A button that waits for an answer | MUI `Button` with `loading`, and `usePost` |
| A form | `FormDialog` with `Field`s. It stays open and says why when saving failed |
| A table | `DataTable`: columns, rows, an empty message; `below` puts a text about a row under it, over the full width |
| Choosing a stock by name; several to compare with | `StockPicker`; `ComparePicker`, through `MarketsAndIndex` |
| Where a basket buys and what it is compared with | `MarketsAndIndex` |
| Lines over time; a basket against its indexes; money against what was put in; parts of a whole | `Lines`; `GrowthLines`; `MoneyLines`; `Pie`, all in `Chart.tsx`. No other chart library |
| A page's title with its buttons and the way back | `PageHead` |
| A titled card. `padded` for anything but a table | `Section` |
| A backup that failed before something is replaced | `Unsaved` |
| Whether something is on, off or stopped, beside a card's title | `Status` |
| A page's figures: the main one large, the rest on a strip | `StatRow`; `StatStrip` and `Stat` by themselves |
| Nothing there yet, with the action that fills it | `Empty` |

- **A new shared piece** is made at its second real use, goes into `ui.tsx`, and is added to this table.
- **No page works out a figure.** It comes from `business/`, through a route.
- **Green and red mean gain and loss only**, through `signColor`. Colours come from the theme, so that light and dark both work. A plus, minus or word says the same.
- **Sizes** are 12, 14, 16, 20, 24, 32 and 40 px, through the theme's variants. Gaps are multiples of 8 px.
- **One figure leads each page**, and the charts come before the tables. Only "What to do" starts with its list. Glass is for bars and the strip of figures; cards, tables and forms are solid.
- **Formats:** `money`, `whole` (a computed total, without decimals), `compact` (a chart's axis and a market cap only), `pct` (a change), `share` (a part), `times` (a multiple), `qty`, `day`, `moment`. Unknown is `—`, never 0. Rupees are written 1,24,300.
- **Buttons:** one `contained` per view, for the main action. The label is the verb and what happens: "Save buy", not "OK". Only deleting asks "are you sure".
- **Every page** has a loading bar, keeps the last data when a refresh fails, and says what to do when it is empty.
- It must work in light and dark and on a narrow window: tables scroll sideways inside their box, not the page.
