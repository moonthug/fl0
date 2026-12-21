# The Runs list is kept beside the event log

The canvas polls `/api/runs` every few seconds. It built each Run's summary from the `events` table on every call: status, cost, last event, and spend against budget. With 710 Runs and 140k events, one build took about 1.6s and blocked the server's one thread. Indexes and a cached list cut that to about 0.5s after each new event, mostly spent summing `costUsd` out of JSON. That cost recurs about once a second while Runs are active, and it grows with every Run.

## Decision

- **The `runs` table holds one row per Run**: its flow, version, hash, subject, parent, status, start, finish, reason, overspend, node cost, spend, and the budget its latest `run.limits` set. Before this ADR the events were the only state fl0 kept about Runs ([ADR 0003](0003-human-nodes-wait-durably.md)). This table is the first state kept beside them.
- **`SqliteEventLog.append` writes the row in the same transaction as the event.** Every process that appends (the watcher, the server and the CLI) keeps it, and a crash can't leave the row behind its events. Listeners hear about an event only after it commits. An event of a Run with no `run.started` changes no row, since only Runs with a start are listed.
- **The table records how far it has read**, as the seq of the last event it took in (`runs_seen`). A watcher or server from before this ADR keeps appending events without touching `runs`, so the table falls behind while old and new fl0 share a database. Code that keeps `runs` replays every event past that seq, in order and in the same transaction, before it writes:
  - `append`, before applying its own event;
  - `runs()` and `spending()`, before they read;
  - `openDb`, after migrating.

  So a Run an older process started or finished is listed correctly, as it was when the list was built from events.
- **A retried Run is going again until it finishes again** ([ADR 0015](0015-a-runs-limits-come-from-its-log.md)). `run.retried` sets the row back to `running` and clears its finish, reason and overspend. Until the Run finishes, its status is `waiting` when its last event is `run.waiting` or `node.waiting`, and `running` otherwise.
- **The events stay the source of truth.** The row is derived from them, and it can always be rebuilt:
  - `runsFromEvents(db, filter)` and `spendingFromEvents(db)` in `@fl0/db` build the list and the spend from events alone, as fl0 did before this ADR. Tests check that the table matches them.
  - `rebuildRuns(db)` in `@fl0/db` empties the table and fills it again from the events, in one transaction. It uses the same SQL fill as migration `0012_runs_summary`, then `fillRunSubjects` sets each Run's subject, because `runSubject` is written in TypeScript. It then sets the mark to the newest event. `openDb` runs it when the mark is missing.
- **`log.runs()` and `log.spending()` read the table**: one indexed query each, newest Run first by the seq of its `run.started`.

## Consequences

- An event kind that changes what the list shows must also update the row in `append`. A new field in the list needs a database migration that fills it from the events.
- If the table ever disagrees with the events, the events are right, and `rebuildRuns(db)` repairs it. Deleting the `runs_seen` row has the same effect: the next `openDb` rebuilds the table.
- Replaying assumes every event past the mark was never applied. Only code that keeps `runs` moves the mark, and it does so in the same transaction as its rows, so an event is never applied twice.
- Writing an event now takes one or two more indexed row updates, which is small next to the event insert.
