# The GitHub App is set once per machine

fl0 acts on GitHub only as its App ([ADR 0004](0004-fl0-acts-on-github-as-its-app.md)), yet every new folder asked for the App's id and key file again, or relied on the shell exporting them. The App is the same for every folder a person sets up, and its key can't ship with fl0.

## Decision

- **`~/.fl0/machine.yaml` holds `github.app.id` and `github.app.keyFile`**, for every folder's fl0 on the machine. It holds the key's path, never the key. `fl0 init` writes it the first time, from what is typed or from the shell's `FL0_GITHUB_APP_*`.
- **It comes last in the precedence of [ADR 0012](0012-a-folder-is-configured-by-fl0-yaml.md)**: an environment variable, `.fl0/.env`, `fl0.yaml`, then `machine.yaml`.
- **The id and key are used as a pair.** Where anything nearer sets either one, neither is taken from `machine.yaml`, so one App's id never meets another's key.
- **Only the App goes there.** The repo, the tickets and the chat are a folder's own, and stay in its `fl0.yaml`.

## Consequences

- A folder set up on one machine needs the App set up on the next one too: `fl0.yaml` no longer says which App it uses, unless someone writes `adapters.github.app` in it.
- `fl0 init` no longer offers a person's `gh` login (`FL0_GITHUB_ACCOUNT`). The adapter still falls back to it where it is set and no App is.

## Considered Options

- **Keep it in each `fl0.yaml`.** Rejected: the same two answers in every folder, and a path on one person's machine in a committed file.
- **Only environment variables.** Rejected: fl0 started outside that shell, as from an editor, doesn't have them.
