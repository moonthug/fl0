# fl0 Claude Code plugin

The remote control for a running fl0 server: start a Run of a Flow, follow it and answer its questions from a Claude Code session. Nothing here runs a Flow itself: the server's engine does.

## Use it

```sh
pnpm install                              # once, from the repo root: the plugin runs from source with tsx
pnpm dev                                  # the fl0 server, on http://localhost:4317
claude --plugin-dir apps/claude-plugin    # a session with the plugin loaded
```

The plugin talks to `http://localhost:4317`. Set `FL0_URL` before starting `claude` to point it at another fl0 server.

## Commands

| Command | What it does |
|---|---|
| `/fl0 run <flow> [key=value…]` | Starts a Run of the Flow, with the `key=value` pairs as its trigger data, and reports the Run's id |
| `/fl0 status [run]` | Says what the Run is doing: running, waiting (with the question) or finished. With no Run, the latest Runs |
| `/fl0 answer <run> <text>` | Answers the human Node the Run is waiting on |

All three are one command, `commands/fl0.md`, which reads its first argument as the subcommand. If another command in the session is also named `fl0`, type it in full: `/fl0:fl0 run …`.

## Tools

The MCP server `fl0` (`src/server.ts`, over stdio) has five tools, each a call to the fl0 API:

| Tool | API call | Returns |
|---|---|---|
| `list_flows` | `GET /api/flows` | Each Flow's id, name and whether it is valid |
| `start_run` | `POST /api/flows/:id/runs` | The new Run's id |
| `get_run` | `GET /api/runs/:id`, or `GET /api/runs` with no id | The Run's status, the Nodes waiting (id, question, options), the Nodes that failed and the last few events; or the latest Runs |
| `answer` | `POST /api/runs/:id/answer` | The Run's id; the answer is recorded as given by `claude-code` |
| `save_flow` | `PUT /api/flows/:id` | The Flow's new version, or the issues to fix |

When the API refuses a call, the tool's result is an error carrying the API's own message.

## Still planned

- A `draw-flow` skill: describe a Flow in words, and Claude writes and validates the graph (FL0-43).
