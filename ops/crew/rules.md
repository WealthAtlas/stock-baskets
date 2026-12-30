## Project: Stock Baskets

- The repo's `CLAUDE.md` is the contract and wins over anything here, except its "commit or push only when the user asks" for a story: a developer commits and pushes the story's own branch. The owner merges.
- It loads `docs/product.md`, but not `docs/architecture.md`: read "The parts", "Where to look" and the section you touch before you plan, write or review code. A phase or task comes from `docs/plan.md`.
- **The owner's data is real.** It is in their browser at `wealthatlas.github.io/stock-baskets`, with backups in `~/Library/Application Support/wealth-runner/`: never open that browser's page, change or copy these. Never build in the owner's clone.
  A copy of the page that you open must not reach the runner on `127.0.0.1:8771`: never read or use its code (the file `code` there), and answer its calls with made-up ones in the browser.
- **The `baskets` MCP tools act on the owner's real baskets.** Use none of them: `pnpm --dir mcp test` tests them on made-up answers. In a new worktree run `pnpm --dir mcp install --frozen-lockfile` once.
- **To see a change run,** `pnpm --dir web dev` in the worktree on another free port, in a headless browser with made-up baskets and the block above. Stop only the one you started.
- Never put a holding, an amount or a key of the owner's in the repo, a story file or a pull request. Use made-up baskets.
- Developers change files only in their worktree. In a new one run `pnpm --dir web install --frozen-lockfile` once. One commit, then `git push -u origin HEAD`.
- A story that finishes a task in `docs/plan.md` deletes it there, and one that makes a doc wrong fixes the doc, in the same commit.
- Another project's folder, such as `../intraday-trading`, is only for reading patterns. Never change it.
- The owner is an expert in finance, software and data: be direct, bring numbers, skip finance lessons and disclaimers.
