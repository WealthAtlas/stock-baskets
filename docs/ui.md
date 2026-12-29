# How the pages look

`web/CLAUDE.md` loads this for any work in `web/`, and `web/eslint.config.mjs` enforces what a linter can see. The theme is `makeTheme`
in `App.tsx`, the shared pieces are in `ui.tsx`, server calls and formats in `api.ts`.

| To show | Use |
|---|---|
| Data from the server | `usePoll`, drawn inside `Loaded` |
| A button that waits for the server | MUI `Button` with `loading`, and `usePost` |
| A form | `FormDialog` with `Field`s. It stays open and says why when saving failed |
| A table | `DataTable`: columns, rows, an empty message |
| The basket against its index | `Chart` |
| A page's title with its buttons; a titled box; one big number | `PageHead`; `Section`; `Stat` |

- **A new shared piece** is made at its second real use, goes into `ui.tsx`, and is added to this table.
- **No figure is worked out in TypeScript.** It comes from the server.
- **Green and red mean gain and loss only**, through `signColor`. Colours come from the theme, so that light and dark both work. A plus, minus or word says the same.
- **Sizes** are 12, 14, 16, 20 and 40 px. Bold is 600. Gaps are multiples of 8 px.
- **Formats:** `money`, `pct` (a change), `share` (a part), `qty`, `day`, `moment`. Unknown is `—`, never 0. Rupees are written 1,24,300.
- **Buttons:** one `contained` per view, for the main action. The label is the verb and what happens: "Save buy", not "OK". Only deleting asks "are you sure".
- **Every page** has a loading bar, keeps the last data when a refresh fails, and says what to do when it is empty.
- It must work in light and dark and on a narrow window: tables scroll sideways inside their box, not the page.
