# A Flow's file is what runs; the database is its history

A Flow lives in two places: its JSON file in the folder's `flows/`, and the rows `FlowVersions` keeps in `fl0.db` for each version saved or run. The rows held only `id, version, graph, saved_at`, so a person comparing two versions couldn't tell who made each, why, or which version it was saved from. Before the history grows to answer that, it needs saying which of the two is the Flow.

## Decision

- **The file is the Flow.** A new Run starts on what the file says, and the canvas edits the file. The database is read only to resume a Run on the graph it started on, or to show the history. Three things rest on that:
  - **Changes are reviewed in git.** A save is a readable diff of `flows/<id>.json`, and it reaches `main` through a pull request a person approves ([ADR 0004](0004-fl0-acts-on-github-as-its-app.md)). A database row has no review.
  - **The `flows/**` guard protects the files.** A Run may not change the Flows that drive it ([ADR 0001](0001-dogfood-fl0.md)); a Flow kept in the database would sit outside that guard.
  - **A Flow is live once pulled.** Pulling a branch, or checking out a commit, gives every fl0 on that folder the same Flows, without a sync or an import. `fl0.db` is local to its folder ([ADR 0015](0015-each-fl0-is-local-to-its-folder.md)) and isn't shared.
- **The database is the Flow's history.** Each row is one version as it was saved or first run: the graph, `saved_at`, and where it came from:
  - `source`: `canvas`, `file`, `git`, `restore` or `run`;
  - `by`: the OS user name, as a Run's `limits.by` already records;
  - `note`: why, in a line, from the canvas's "What changed?" field; it is never written into the Flow file;
  - `parent_version`: the version the draft was loaded at, which for a canvas save is the `version` it sent; a new Flow's first save, sent at version 0, has none;
  - `hash`, `parent_hash` and `commit`, reserved for content hashes and the git commit a version came from, and left null until those land.
  - Every column but the graph and `saved_at` is nullable, so rows from before this ADR read with no origin rather than being rewritten.
- **History rows are never edited or deleted.** A version a Run recorded first keeps its graph when the canvas saves the same version later, so a Run waiting on it resumes on what it started on. Reading a row migrates its graph in memory ([ADR 0014](0014-a-flow-records-its-format-and-migrates-on-load.md)) and leaves the row as stored.
- **The history is read over HTTP.** `GET /api/flows/:id/versions` lists a Flow's versions newest first, without their graphs; `GET /api/flows/:id/versions/:version` returns one with its graph. An id with no file still lists its history, as the history outlives the file.

## Consequences

- Losing `fl0.db` loses the history, not the Flows; git still holds every committed version.
- A version saved on the canvas but never committed is in the history and not in git, and one edited in a file and committed without a Run is in git and not in the history until something records it.
- `(id, version)` stays unique for now, so two different graphs saved under one version keep only the first; content hashes are to lift that. [ADR 0018](0018-a-run-names-the-graph-it-ran-by-its-content-hash.md) does: rows are unique by `(id, version, hash)`.
