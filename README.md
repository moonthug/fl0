# fl0

Draw a flow, and run it. Agent nodes run the Claude Agent SDK with the skills you pin to them; scripts, gates, decisions, stores and people fill in the rest. fl0 is built by fl0 ([ADR 0001](docs/adr/0001-dogfood-fl0.md)).

## Layout

| Path | What it is |
|---|---|
| `apps/web` | The canvas: Vite, React, React Flow, daisyUI |
| `apps/server` | Hono API and WebSocket, the engine host, and the `fl0` CLI |
| `apps/claude-plugin` | fl0 in any folder, from Claude Code: an MCP server and the `/fl0` command |
| `packages/graph` | The flow format: schema, validation, templates. Imported by everything |
| `packages/engine` | Run events, event log and executor contracts |
| `packages/adapters` | GitHub, itsaplan and Rocket.Chat adapters; the one for fl0 itself is in `apps/server` |
| `packages/db` | Drizzle schema for SQLite |
| `flows/` | Flow graphs as JSON |
| `library/` | The skill library: skills any flow can pin, loaded as the `fl0` plugin |
| `docs/adr/` | Decisions, and [GLOSSARY.md](GLOSSARY.md) for the words we use |

## Use

```bash
pnpm install
pnpm dev                 # server on :4317, canvas on :5173
pnpm fl0 up              # or: start both for the current folder, with its own .fl0/; pnpm fl0 down stops them
pnpm fl0 validate        # check every flow in flows/
pnpm fl0 flows           # list every flow with its triggers
pnpm fl0 run self-check  # run a flow: here, fl0 typechecks and tests itself
pnpm fl0 stop <runId>    # stop one run, whichever fl0 process drives it
pnpm fl0 replay <runId>  # run a past run's recorded outputs through the flow as it stands; --all <flowId> checks every finished run
pnpm fl0 scorecard <flowId>  # compare the flow's versions: how their runs ended, cost, and whether their PRs merged; --last N scores the newest N
pnpm fl0 --help          # every command; pnpm fl0 <command> --help for its arguments
pnpm typecheck && pnpm test
```

### Run fl0 on fl0 from a pinned release

A flow that edits fl0 itself, such as `bug-to-pr`, runs from a tagged release in its own checkout, never from the checkout it works on ([ADR 0001](docs/adr/0001-dogfood-fl0.md)). Its runs work in worktrees of this repo, in its own `.fl0/worktrees`: the release brings only the code, and the Flows, database and worktrees are this folder's ([ADR 0015](docs/adr/0015-each-fl0-is-local-to-its-folder.md)).

```bash
pnpm fl0 release                          # download the newest release CI built, install it in ~/.fl0/releases and pin it
pnpm fl0 release v0.38                    # that release; one already installed is only re-pinned, offline
~/.fl0/bin/fl0 run bug-to-pr issue.key=FL0-14
```

GitHub makes the releases: every commit on `main` that passes the `ci` check is tagged `v0.N`, with its build attached. `fl0 release` refuses one whose `ci` didn't pass, and runs only `pnpm install` on the machine ([ADR 0019](docs/adr/0019-releases-come-from-github.md)). It reads the releases of the repo's GitHub `origin`; `FL0_RELEASE_REPO=owner/name` names another. `~/.fl0` holds releases, the pinned link, the launcher and `machine.yaml`, and nothing a Run writes; `FL0_HOME` moves it; `FL0_UNPINNED=1` runs such a flow from a development checkout anyway.

The GitHub Adapter acts as fl0's GitHub App when `~/.fl0/machine.yaml` names it, or `FL0_GITHUB_APP_ID` and `FL0_GITHUB_APP_KEY` (the path to its private key) are set, and `FL0_GITHUB_APP_INSTALLATION` can name the installation. Its `identity` and `push` ops work only as the App, so a Flow that commits and pushes through them needs these. Leave `FL0_GITHUB_ACCOUNT` unset: the App wins over it anyway, but the account is what it falls back to if the App settings go missing.

A run's local commits are never signed: they are drafts, and `FL0_GITHUB_SIGN_COMMITS` decides how `push` gets them to GitHub. `off`, the default, runs `git push`. `github` has GitHub make each commit through its API as the App, so it comes out Verified with committer `GitHub`, and moves the run's branch onto those commits; no signing key is needed on the machine. `push` reports the mode it used ([ADR 0008](docs/adr/0008-run-commits-are-unsigned-drafts.md)).

### Run fl0 in any folder

Put the launcher on your `PATH` once, for example with `ln -s ~/.fl0/bin/fl0 ~/.local/bin/fl0`. Then, in any folder:

```bash
fl0 init             # set the folder up: fl0.yaml, .fl0/ and the adapters it finds
fl0 up               # start the server and canvas, with everything in this folder's own .fl0/; --host opens the canvas to the network
fl0 run agent-smoke  # run, flows, runs, stop and watch use that .fl0 too, from anywhere inside the folder
fl0 watch            # start its Flows from their cron and adapter triggers
fl0 down             # stop the server and canvas
```

`fl0 init` looks at the folder, the shell's `FL0_*` variables and Claude Code's config, shows what it found, and asks only for what is missing. Say yes, or pick **Change something** for a menu of every setting. Nothing is written until you do: secrets go to `.fl0/.env`, the rest to `fl0.yaml`. It then checks each adapter and shows who it acts as, or what to fix. Run again, it changes only what you change, comments in `fl0.yaml` and all; an adapter turned off loses its settings. Started in a subfolder of a set-up folder, it sets up that folder unless you choose the subfolder. `fl0 init --adapter github` goes straight to one adapter, and `fl0 init --yes` asks nothing, for scripts.

GitHub always acts as the GitHub App. `fl0 init` asks for the App's id and key file once per machine, and keeps them in `~/.fl0/machine.yaml` for every folder ([ADR 0030](docs/adr/0030-the-github-app-is-set-once-per-machine.md)).

Each folder's fl0 is its own: its database, Flows and worktrees stay in it, and a database that belongs to another folder is refused, naming whose it is ([ADR 0015](docs/adr/0015-each-fl0-is-local-to-its-folder.md)). Outside any folder with a `fl0.yaml` or a `.fl0/server.json`, the folder is the git checkout you are in, or else the current one. `fl0 init` writes a `fl0.yaml` and offers to copy the Runs, waiting questions and trigger memory of the folder's old database into its own: `~/.fl0/fl0.db` in the repo the old launcher sent there, `.fl0/fl0.db` in any other folder. `fl0 move-db` does the same at any time (`--from` names another database), and refuses while a watcher or server still has the old one open. [The Claude Code plugin](apps/claude-plugin/README.md) does the same with `/fl0 up`.

### Configure a folder with fl0.yaml

A `fl0.yaml` at the top of a folder says how its fl0 runs; every command reads it from anywhere inside the folder. Every key is optional:

```yaml
claude:
  configDir: ~/.claude-team     # the Claude Code settings folder agents, judges and suggestions run with
chatgpt:
  configDir: ~/.codex-team      # the Codex folder agent Nodes with provider: chatgpt run with
db: .fl0/fl0.sqlite             # relative to this folder; an old .fl0/fl0.db is never picked, so bring it over with fl0 move-db
flows: .fl0/flows
worktrees: .fl0/worktrees
adapters:
  github: { repo: acme/widgets, app: { id: 123, keyFile: ~/keys/app.pem } }
  itsaplan: { url: https://plan.example.com }
limits:                         # a Flow's limits for Runs started in this folder, by Flow id
  ticket-to-pr:
    budgetUsd: 40
    nodes:
      build: { budgetUsd: 8, maxAttempts: 5 }
agents: { max: 3, claude: 2 }   # agent Nodes running at once across every Run in this folder, in all and per Provider
```

`limits` applies to every Run of that Flow started in this folder, by `fl0 watch`, `fl0 run` or the canvas, without changing the Flow file for everyone else who uses it. Each Run logs them as its first `run.limits` event, by `fl0.yaml`. Limits given when the Run starts, such as `fl0 run --budget`, go on top field by field, so `--budget 3` replaces the budget and keeps `build`'s limits. `fl0 limit <run>` shows where each limit came from: the Flow, `fl0.yaml` or a person. `fl0 validate` reports a Flow or Node that isn't in the Flows folder; a Run ignores those entries.

`agents` caps how many agent Nodes run at once across every Run that `fl0 watch` or `fl0 serve` drives, whichever Flow they belong to; `claude` and `chatgpt` cap one Provider within `max`. A Flow's `policy.maxAgents` still limits each of its Runs. An agent Node that is ready when every slot is taken is queued: its Run logs `node.queued`, naming the Runs that hold the slots, and it starts once one frees up, in the order Nodes became ready. Time spent queued doesn't count against the Node's limits. The canvas marks a queued Node with three dots, and the Flows page shows the slots in use. Each process keeps its own slots, so the cap holds per process. Without `agents`, there is no folder limit.

`fl0 flows off <id>` switches a Flow off in this folder's fl0: its triggers start no Runs until `fl0 flows on <id>`, with no change to its file and no restart. What arrives while it is off is offered again once it is on, where its trigger can do that: a GitHub poll or a queue can, a cron tick is let go, and `fl0 validate` names an id in `flows.off` that isn't a Flow. Runs going or waiting carry on, and `fl0 run` or the canvas still start one by hand. To have a Flow start off, write `flows` as `{ dir: .fl0/flows, off: [ticket-to-pr] }`. Once someone switches that Flow, the switch wins over `fl0.yaml` ([ADR 0022](docs/adr/0022-a-flows-switch-belongs-to-its-folders-fl0.md)).

Secrets go in `.fl0/.env`, as `NAME=value` lines such as `FL0_ITSAPLAN_TOKEN=…`; git ignores it. An environment variable wins over `.fl0/.env`, which wins over `fl0.yaml`, which wins over the App in `~/.fl0/machine.yaml`. `fl0 config` shows each value in force and where it came from, with secrets masked ([ADR 0012](docs/adr/0012-a-folder-is-configured-by-fl0-yaml.md)).

### Run an agent Node on ChatGPT

An agent Node runs on Claude unless it names another **provider**. `"provider": "chatgpt"` runs it on OpenAI's Codex CLI instead ([ADR 0016](docs/adr/0016-agent-nodes-name-their-provider.md)):

```json
{ "type": "agent", "provider": "chatgpt", "model": "gpt-6.2-sol", "tools": ["Read", "Glob", "Grep"], "prompt": "Review the diff …" }
```

To set it up:

1. Install Codex where fl0 runs: `npm install -g @openai/codex`, or point `FL0_CODEX_BIN` at it.
2. Sign it in, one of two ways:
   - **A ChatGPT plan:** `CODEX_HOME=~/.codex-team codex login`, then `chatgpt: { configDir: ~/.codex-team }` in `fl0.yaml`. Left out, Codex's own `~/.codex` is used. A Node on a plan costs $0 in fl0, so budgets don't limit it.
   - **An API key:** `OPENAI_API_KEY=…` in `.fl0/.env`. fl0 prices each Node from the tokens it used.
3. `fl0 config` shows `CODEX_HOME` and `OPENAI_API_KEY` (masked), or `OPENAI_API_KEY missing` when neither is set. A ChatGPT Node that isn't set up fails, saying what to set.

`tools` keeps Claude Code's names. With only `Read`, `Glob` and `Grep`, Codex runs in its read-only sandbox, and the Node stops at its first write or at a command that isn't reading. `Edit` or `Write` let it write in the worktree; `Bash` lets it run any command. MCP tools aren't available on ChatGPT, and `fl0 validate` says so. A Skill's text goes into the prompt.

### Export Runs as OpenTelemetry traces

Set `OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) and `fl0 run`, `fl0 watch` and the server export each Run as a trace over OTLP/HTTP: a `fl0.run <flow>` span, one span per node execution (`invoke_agent <node>` for agent nodes) with `fl0.node.type` and `fl0.cost.usd`, and each Edge taken as an event. Claude Code's own spans (`claude_code.interaction`, LLM requests, tools) are exported to the same collector under the agent node's span, with prompt and tool content redacted. The standard `OTEL_*` variables (headers, `OTEL_SERVICE_NAME`) apply. Each agent call then waits the few seconds Claude Code takes to start its telemetry. On a machine whose managed settings own Claude Code's OTel headers, Claude Code exports to their endpoint or `localhost:4318`, not to the one fl0 is given. Unset, nothing is exported ([ADR 0005](docs/adr/0005-opentelemetry-export.md)).

```bash
docker run --rm -p 4318:4318 -p 16686:16686 jaegertracing/all-in-one
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 pnpm fl0 run agent-smoke   # then open http://localhost:16686
```

Requires Node 24+ and pnpm.
