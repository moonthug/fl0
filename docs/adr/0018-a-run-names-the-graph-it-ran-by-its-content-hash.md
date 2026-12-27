# A Run names the graph it ran by its content hash

A Flow's history ([ADR 0017](0017-a-flows-file-is-what-runs-the-database-is-its-history.md)) kept one graph per `(id, version)`, and recorded a graph only when a Run started on it. A file edited by hand without raising `version`, or two git branches that both made v17, left a second graph under one version: the history dropped it, and only a Run on it kept a private copy in `run_flows`. A version that never ran was never recorded at all. And `run.started` said only `flowId` and `flowVersion`, which no longer names one graph. To compare versions, every graph fl0 reads must be in the history, and each Run must say exactly which graph it ran.

## Decision

- **A graph is named by its content hash.** The hash is the first 12 hex characters of the sha256 of `canonicalFlow(flow)`, from `@fl0/graph`:
  - It is taken from the parsed Flow, migrated to the current format ([ADR 0014](0014-a-flow-records-its-format-and-migrates-on-load.md)), so one graph stored in two formats has one hash.
  - Keys are sorted, `undefined` is dropped, array order is kept, and `version` is left out, and so is layout (`x` and `y` on Nodes, `points` on Edges), which the engine ignores. A save that moves Nodes or changes nothing but the version number has the hash of the version it came from.
  - `canonicalFlow` is pure and has no `node:` import, so the canvas can compute it too; `@fl0/db` hashes it with `node:crypto`.
- **The history keeps every graph it sees, once.** A row is unique by `(id, version, hash)`. Two graphs under one version are both kept, as variants. `FlowVersions.see(flow, origin)` records a graph unless that triple is held, and returns the stored row, which keeps its first `saved_at` and `source`. The unique index settles two processes racing, so seeing a graph on every read is safe.
- **Every graph fl0 reads with a database open is seen:**
  - `source: "file"`: the server's `GET /api/flows` and `GET /api/flows/:id`, `fl0 watch` at start for each Flow it watches, and the file a canvas save replaces, which is its parent;
  - `source: "canvas"`: a canvas save, with `parent_version` and `parent_hash`;
  - `source: "run"`: `startRun`, as for `fl0 run`, and a subflow node's child Flow.
  - `fl0 validate`, `fl0 flows`, `fl0 init` and `fl0 replay` open no database for it.
- **`run.started` carries `flowHash`**, the hash of the graph the Run started on. Like `run.limits` ([ADR 0015](0015-a-runs-limits-come-from-its-log.md)), it is part of the log for as long as Runs are kept. It is optional: Runs from before this ADR have none.
- **A Run's graph is found in this order:** the history row `(flowId, flowVersion, flowHash)` when the event has a hash; else the Run's own graph in `run_flows`; else the first row saved for `(flowId, flowVersion)`, which was the answer before this ADR; else the file, if it is still at that version. New Runs write nothing to `run_flows`; it stays readable for the Runs that did.
- **Old rows get their hash lazily.** The migration adds the hash index and drops `(id, version)`'s, and rewrites nothing. A row read with a null `hash` has it computed from its parsed graph and written once into that column; its graph is never rewritten. A row whose graph no longer parses, such as one from a newer format, keeps a null hash and stays listed.

## Consequences

- A change to `canonicalFlow` that would change existing hashes changes what every stored hash and every `run.started.flowHash` means. It needs the same care as a format migration: a plan for the hashes already written, not just new code.
- A layout-only save under a new version reads as the same graph as the version it came from, which is what lets a view show it as "≡ v15". Under one version, a graph that differs only in layout is not recorded again: the history keeps the layout it saw first, and a Run resumed by hash gets that layout, which changes nothing it does. Putting layout back in the hash later would change existing hashes, and needs the care above.
- A child Run started by a subflow node runs on its Flow with the budget its node had left. Its `run.started.flowHash` is the hash of the graph the history holds, taken before that budget is applied, so a child started on a variant resumes on that variant, as any Run does.
- An agent with `session: resume` in a child Run that has no session of its own resumes the one its Node left in the previous child Run of the same subflow Node (same parent Run, Node and `each` index), read from the log.
- Importing past versions from git, and any view of variants, are left to later work.
