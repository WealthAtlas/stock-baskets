## Project: Stock Baskets

- The repo's `CLAUDE.md` is the contract and wins over anything here, except its "commit or push only when the user asks" for a story: a developer commits and pushes the story's own branch. The owner merges.
- It loads `docs/product.md`, but not `docs/architecture.md`: read "The parts", "Where to look" and the section you touch before you plan, write or review code. A phase or task comes from `docs/plan.md`.
- **The owner's data is real.** Never open, change or copy `~/.local/share/stock-baskets/`, and never send the app on `127.0.0.1:8770` (or `localhost:8770`) anything but a GET. Never run `ops/launchd/install.sh`.
- **The `baskets` MCP tools act on the owner's real baskets.** Use none of them: `pnpm --dir mcp test` tests them on made-up answers. In a new worktree run `pnpm --dir mcp install --frozen-lockfile` once.
- **To see a change run,** start your own copy from the worktree on another free port with its own data: `BASKETS_HOME=<story folder>/home uv run baskets serve --port 8771`, after `pnpm --dir web build`. Stop only the one you started.
- Never put a holding, an amount or a key of the owner's in the repo, a story file or a pull request. Use made-up baskets.
- Developers change files only in their worktree. In a new one run `pnpm --dir web install --frozen-lockfile` once. One commit, then `git push -u origin HEAD`.
- A story that finishes a task in `docs/plan.md` deletes it there, and one that makes a doc wrong fixes the doc, in the same commit.
- Another project's folder, such as `../intraday-trading`, is only for reading patterns. Never change it.
- The owner is an expert in finance, software and data: be direct, bring numbers, skip finance lessons and disclaimers.
