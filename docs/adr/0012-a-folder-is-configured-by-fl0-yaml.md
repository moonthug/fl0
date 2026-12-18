# A folder's fl0 is configured by its fl0.yaml, with secrets in .fl0/.env

fl0 was configured only through environment variables: `FL0_DB`, `FL0_FLOWS` and each adapter's `FL0_*`, set by hand, by the release launcher or by `fl0 up`. Nothing said which Claude Code settings folder agents ran with, so a machine signed in to two Claude accounts ran them on whichever one the shell happened to have. One folder's setup couldn't be committed, read or handed to someone else.

## Decision

- **A folder's fl0 is described by `fl0.yaml`**, committed with the folder: `claude.configDir`, `db`, `flows`, `worktrees`, and `adapters.<id>` for each adapter's settings. Every command and the server find it by walking up from where they were started, before anything else reads its settings.
- **Secrets live in `.fl0/.env`**, NAME=value lines on this machine, which `.fl0/.gitignore` keeps out of git. A key in `fl0.yaml` whose variable is a token, secret or password is refused, and `fl0 config` never prints a value from `.fl0/.env`.
- **Precedence, highest first: an environment variable, `.fl0/.env`, `fl0.yaml`, the default.** Each value is set in the process env only where nothing has set it, so every `FL0_*` variable that worked before keeps working and still wins.
- **`claude.configDir` reaches Claude Code as `CLAUDE_CONFIG_DIR` in the process env**, set once at start. Every Agent SDK call (agent nodes, judges, suggestions) either inherits `process.env` or spreads it into its own `env`, so one setting reaches them all, and the processes they start. It can't go through the SDK's `settings.env`, as the background-task switch in `agent.ts` does, because Claude Code finds its settings through this folder.
- **`fl0.yaml` is validated** against a schema: an unknown key or a wrong type stops the command with exit 1, naming the key and what was expected.
- **With a `fl0.yaml`, the folder is the work repo and its things default into `.fl0/`**: `.fl0/fl0.sqlite`, or an existing `.fl0/fl0.db` so no folder loses its Runs. The launcher sets nothing for such a folder. Without one, nothing changes.
- **Adapter settings are opaque for now**: `adapters.github.app.id` becomes `FL0_GITHUB_APP_ID`, the variable the adapter reads today, until adapters declare their settings themselves.

## Considered Options

- **Keep environment variables only.** Rejected: they can't be committed or reviewed, and differ between a shell, the launcher and `fl0 up`.
- **Pass `CLAUDE_CONFIG_DIR` in each Agent SDK call's `env`.** Rejected: the SDK's `env` replaces the whole environment, so each of the four call sites and the telemetry and signing wrappers would have to merge it the same way, and a new call site could forget to.
- **Allow secrets in `fl0.yaml`.** Rejected: the file is meant to be committed.
