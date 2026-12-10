# fl0

Draw a flow, and run it. Agent nodes run the Claude Agent SDK with the skills you pin to them; scripts, gates, decisions, stores and people fill in the rest. fl0 is built by fl0 ([ADR 0001](docs/adr/0001-dogfood-fl0.md)).

## Layout

| Path | What it is |
|---|---|
| `apps/web` | The canvas: Vite, React, React Flow, daisyUI |
| `apps/server` | Hono API and WebSocket, the engine host, and the `fl0` CLI |
| `apps/claude-plugin` | Remote control from Claude Code (planned) |
| `packages/graph` | The flow format: schema, validation, templates. Imported by everything |
| `packages/engine` | Run events, event log and executor contracts |
| `packages/adapters` | GitHub and itsaplan adapters |
| `packages/db` | Drizzle schema for SQLite |
| `flows/` | Flow graphs as JSON |
| `library/` | The skill library: skills any flow can pin, loaded as the `fl0` plugin |
| `docs/adr/` | Decisions, and [GLOSSARY.md](GLOSSARY.md) for the words we use |

## Use

```bash
pnpm install
pnpm dev                 # server on :4317, canvas on :5173
pnpm fl0 validate        # check every flow in flows/
pnpm fl0 flows           # list every flow with its triggers
pnpm fl0 run self-check  # run a flow: here, fl0 typechecks and tests itself
pnpm typecheck && pnpm test
```

### Run fl0 on fl0 from a pinned release

A flow that edits fl0 itself, such as `bug-to-pr`, runs from a tagged release in its own checkout, never from the checkout it works on ([ADR 0001](docs/adr/0001-dogfood-fl0.md)). Its runs work in worktrees of this repo.

```bash
pnpm fl0 release v0.1                     # tag HEAD locally, install it in ~/.fl0/releases/v0.1, check it and pin it
~/.fl0/bin/fl0 run bug-to-pr issue.key=FL0-14
pnpm fl0 release                          # show the pinned release
```

The tag stays local until you push it. `FL0_HOME` moves `~/.fl0`; `FL0_UNPINNED=1` runs such a flow from a development checkout anyway.

Requires Node 24+ and pnpm.
