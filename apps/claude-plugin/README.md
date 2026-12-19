# fl0 Claude Code plugin

fl0 in any folder, from a Claude Code session: start its server and canvas, start a Run of a Flow, follow it and answer its questions. Nothing here runs a Flow itself: the server's engine does.

## Use it

```sh
pnpm install                                        # once, from the fl0 repo's root: the plugin runs from source with tsx
cd ~/my-project
claude --plugin-dir <fl0 repo>/apps/claude-plugin   # a session with the plugin loaded
/fl0 up                                             # in the session: start fl0 for ~/my-project
```

`/fl0 up` keeps everything for a folder in its own `.fl0/`, so each folder has its own fl0 and several can be up at once:

| Path | What it is |
|---|---|
| `.fl0/flows/` | The folder's Flows; a new folder starts with `agent-smoke`. The only part git doesn't ignore |
| `.fl0/fl0.sqlite` | Its Runs, which no other folder's fl0 opens |
| `.fl0/worktrees/` | Its Runs' worktrees |
| `.fl0/server.json`, `.fl0/server.log` | Where the server and canvas are, and what they printed |

It picks free ports and uses the same ones next time if it can. The server and canvas listen on this machine only, and stay up after the session ends, until `/fl0 down`. `fl0 up` and `fl0 down` in a terminal do the same.

`fl0 up --host` (or `/fl0 up --host`) also opens the canvas to other machines, at each of this machine's network addresses, for example over a VPN. The server stays on this machine, behind the canvas. fl0 has no login, so anyone who can reach those addresses can start Runs here. To reach it by a host name rather than an address, list the name in `FL0_ALLOWED_HOSTS` before `fl0 up`. Plain `fl0 up` closes it again.

The other commands use the folder's own server. Set `FL0_URL` before starting `claude` to use another one, such as `http://localhost:4317` for `pnpm dev`.

A folder's server runs Flows when asked. Only `fl0 watch` starts them from their cron and adapter triggers.

## Commands

| Command | What it does |
|---|---|
| `/fl0 up [--host]` | Starts the server and canvas for this folder, and gives the canvas's address. `--host` opens the canvas to the network |
| `/fl0 down` | Stops them, asking first if a Run is going on |
| `/fl0 run <flow> [key=value…]` | Starts a Run of the Flow, with the `key=value` pairs as its trigger data, and reports the Run's id |
| `/fl0 status [run]` | Says what the Run is doing: running, waiting (with the question) or finished. With no Run, the latest Runs |
| `/fl0 answer <run> <text>` | Answers the human Node the Run is waiting on |

All five are one command, `commands/fl0.md`, which reads its first argument as the subcommand. If another command in the session is also named `fl0`, type it in full: `/fl0:fl0 run …`.

## Skills

| Skill | What it does |
|---|---|
| `draw-flow` | Draws a new Flow from a description in words: writes its graph, saves it with `save_flow`, fixes the issues the server finds, and gives the link that opens it on the canvas |

Claude uses it by itself when asked to draw a Flow, and `/fl0:draw-flow` asks for it by name:

```
draw a flow that triages new bugs and asks me when unclear
```

The skill is `skills/draw-flow/SKILL.md`. It holds a short reference of the Flow contract and one worked example; the tests check both against `@fl0/graph`, so a change to the contract that the skill misses fails them.

## Tools

The MCP server `fl0` (`src/server.ts`, over stdio) has seven tools. `up` and `down` run the fl0 CLI beside the plugin; the rest each call the fl0 API:

| Tool | API call | Returns |
|---|---|---|
| `list_flows` | `GET /api/flows` | Each Flow's id, name and whether it is valid |
| `start_run` | `POST /api/flows/:id/runs` | The new Run's id |
| `get_run` | `GET /api/runs/:id`, or `GET /api/runs` with no id | The Run's status, the Nodes waiting (id, question, options), the Nodes that failed and the last few events; or the latest Runs |
| `answer` | `POST /api/runs/:id/answer` | The Run's id; the answer is recorded as given by `claude-code` |
| `save_flow` | `PUT /api/flows/:id` | The Flow's new version, or the issues to fix |

When the API refuses a call, the tool's result is an error carrying the API's own message.
