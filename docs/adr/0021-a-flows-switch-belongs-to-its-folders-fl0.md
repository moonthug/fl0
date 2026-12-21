# A Flow's switch belongs to its folder's fl0

There were two ways to pause a Flow: edit its file, which on a repo like this one means a pull request, or stop the watcher, which pauses every Flow. On 20 Dec a script had to stop `fl0-pick-next` Runs as they started, and it was too slow to catch them. A Flow needs a switch that takes effect at once and leaves the other Flows alone.

## Decision

- **The switch lives in this fl0's database, not in the Flow file.** Table `flow_switches` keeps one row per Flow that someone has switched: `enabled`, `by` and `at`. A Flow with no row is on. The file is still what runs ([ADR 0017](0017-a-flows-file-is-what-runs-the-database-is-its-history.md)). The switch says whether this folder's fl0 lets the Flow's triggers start Runs, which is folder state, not graph. Switching needs no review, as no file changes, and each folder's fl0 has its own switch ([ADR 0015](0015-each-fl0-is-local-to-its-folder.md)).
- **`fl0.yaml` gives the starting state.** `flows: { off: [id, …] }` lists the Flows that start off. Once someone has switched a Flow, the database wins. `flows` can still be a plain path to the Flows folder. As an object, that path is `flows.dir`.
- **Off stops triggers, and nothing else.** Before a cron tick, an adapter event or a queued Run starts a Run, the watcher reads the switch. It reads it each time, so a switch takes effect without a restart. An off Flow starts nothing, and the watcher says once that it skipped it. The event counts as handled, as a skip for a busy ticket does, so a trigger doesn't offer it again. Runs already queued under `maxRuns` stay queued, and the skip is said for them too. While a Flow is off, the watcher reads its switch every few seconds, so its queue starts as soon as it is on again, ahead of any newer event and without one.
- **Runs going or waiting carry on.** A Run waiting on a person still resumes on its answer. Stopping a Run is `fl0 stop`'s job.
- **A person can still start a Run by hand.** `fl0 run` and the canvas's Start Run start a Run of an off Flow. Its `run.started` records `startedWhileOff: true`, so the history shows it.
- **It is reached by HTTP and the CLI.** `POST /api/flows/:id/enabled { enabled }` answers `{ enabled, by, at }`, and `GET /api/flows` lists `enabled`. `fl0 flows on|off <id>` switches a Flow, and `fl0 flows` lists each Flow as `on` or `off`.

## Consequences

- Two fl0s on different folders of the same repo can have one Flow on in one and off in the other. That is the point: the switch is local, like the Runs.
- Losing the database loses who switched what. Every Flow goes back to on, or to `fl0.yaml`'s `flows.off`.
- The canvas reads `enabled` but has no switch yet. Adding one is a follow-up.
