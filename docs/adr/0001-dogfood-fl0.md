# fl0 is built by fl0

We build fl0 using fl0 itself, as early as possible. The first flow we draw is the one that works fl0's own tickets, from the issue tracker through to a pull request. Every node type, adapter and canvas feature is built because that flow needs it next, and a feature is done when that flow uses it. We chose this over building the whole tool first and pointing it at other projects afterwards: it keeps the scope to what a real flow needs, and makes us feel every rough edge first.

## Considered Options

- **Build to the roadmap, then start using it.** Rejected: weeks of building before the first real run, and features shaped by guesses rather than use.

## Consequences

- **Headless first.** The engine and CLI come before the canvas, because the flow must run from `flows/*.json` before it can be drawn.
- **Run a released fl0 on fl0.** A run that edits the engine must not be executed by that same working tree. Flows run from a pinned build (a tagged version in its own checkout) and work in a separate worktree.
- **Guards from the first run.** A flow that can edit its own guard policy could switch it off, so the policy file and guard code are protected paths that a flow run may not change.
- **Superseded in part by [ADR 0015](0015-each-fl0-is-local-to-its-folder.md).** The pinned release brings only the code. It no longer comes with a shared database in `~/.fl0`, and dogfooding keeps its Runs, Flows and worktrees in this repo's own `.fl0/` and `flows/`.
- **Bootstrapping.** Until the first flow runs end to end, tickets are worked by hand with Claude Code, and each ticket is written as that flow will later read it.
