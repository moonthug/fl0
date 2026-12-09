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
pnpm fl0 run self-check  # run a flow: here, fl0 typechecks and tests itself
pnpm typecheck && pnpm test
```

Requires Node 24+ and pnpm.
