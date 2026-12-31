# A Flow switches itself off after N failed Runs in a row

fl0's queue and cron Flows start Runs with nobody watching. When something they all depend on breaks, such as a model that stops answering, a missing env var or a critic Node that always errors (FL0-263), every Run fails the same way and spends budget doing it. The switch from [ADR 0023](0023-a-flows-switch-belongs-to-its-folders-fl0.md) stops that, but only a person flips it. Airflow has the same guard: the scheduler pauses a DAG after `max_consecutive_failed_dag_runs` failed runs in a row, set per DAG with an environment-wide default.

## Decision

- **A Flow's `policy.pauseAfterFailures` sets the limit, and `fl0.yaml`'s `flows.pauseAfterFailures` is the folder's default.** The Flow's own value wins. With neither set, a Flow is never switched off for failing. The field is optional, so no Flow migration is needed.
- **The watcher counts as each Run its triggers started ends.** Before it starts the Flow's next queued Run, it reads the Flow's newest ended Runs and counts those with status `failed`, stopping at the first that isn't. Only ended Runs are read: `succeeded`, `failed`, `stopped` and `stuck`. `succeeded`, `stopped` and `stuck` each break the streak. A Run that hasn't ended, because it is still going or waiting on a person, is passed over: it neither counts nor breaks the streak, as it has no end time yet. A Run that ended on an End with a non-failure outcome isn't `failed`, so it breaks it too. Every ended Run of the Flow is read, so a failed Run started by hand counts as well. It does so only once a Run the watcher started ends.
- **Runs are ordered by when they ended, not when they started.** Two Runs going at once can end in either order, and Airflow's version of this guard orders by logical date, which breaks on null logical dates. The end time is always set on an ended Run.
- **At the limit, the watcher switches the Flow off.** `by` is `fl0 (N failed Runs in a row)`, and table `flow_switches` gains `run_ids`, the failed Runs, newest first. The watcher keeps a `switched-off` line naming them. The existing switch then holds the Flow's queue and cron ticks.
- **Switching the Flow back on starts the count again.** Only Runs that ended after the switch was last set count, and setting it on clears `run_ids`.
- **The pause is shown where the switch is.** `fl0 flows` prints `off — fl0 (2 failed Runs in a row): run-a, run-b`. `GET /api/flows/stats` and the fl0 adapter's `flowStats` give `pausedBy: { by, runIds }`, so a Flow such as Run doctor can react to it. The Flows page shows the switch in red, with a tooltip that links to each failed Run.

## Consequences

- One broken dependency costs at most N Runs per Flow, not one per tick or ticket.
- A Flow that fails now and then, but not N times in a row, is never switched off.
- A person has to switch the Flow back on. Nothing switches it back on by itself once the cause is fixed.
