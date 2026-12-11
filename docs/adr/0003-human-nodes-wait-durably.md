# Human nodes wait durably, and uncaught failures go to the run's failure Edge

A human node asks a person a question and its run waits for the answer, for minutes or days. The wait has to outlive the server process, and a question nobody answers has to go somewhere the Flow decides.

## Decision

- **A waiting run is only events.** The human executor returns `waiting` with a deadline (`timeoutMin` from now) and its question, rendered from templates; the engine logs `node.waiting` with both and the loop returns `waiting`. Nothing else holds the run: no process, no promise.
- **An answer resumes the run.** `POST /api/runs/:id/answer` with `{ nodeId, answer }` logs `node.answered`, then `node.finished` with output `{ answer }`, and the run goes on from the node's success Edges. A node that isn't waiting gets 409, an unknown run 404.
- **A timeout is an Edge.** (Since [ADR 0008](0008-edges-leave-on-ports.md) it leaves on the human node's `timeout` port.) `on: "timeout"` joins `"success"` and `"failure"`; only human nodes may have one. When the deadline passes the engine logs `node.timed-out` and takes the node's timeout Edges with output `{ reason, kind: "timeout" }`. With none taken, the node fails with cause `timeout`, and that failure is handled like any other. When none is taken because every one has reached its `maxTraversals`, as a re-ask loop does, the run is `stuck` with cause `run:max_traversals` and a reason naming the Edge, as for any other Edge out of traversals.
- **The server keeps the deadlines.** It arms a timer per waiting node. At startup it scans the log for unfinished runs, loads the Flow version each started on (its recorded version, or the file while it still has that version), hands it to the engine with `adopt`, and re-arms the timers: deadlines already past time out at once. So a run times out at the right time across restarts, and an answer after a restart resumes it.
- **A parked run says so.** When only waiting nodes are left the engine logs `run.waiting`, so the run is listed as `waiting` even when another branch finished after the node began to wait.
- **The server takes over only runs left waiting** (superseded by [ADR 0006](0006-one-lease-per-waiting-run.md): the process holding a run's lease acts on it). A run another process is still driving (`fl0 run`, `fl0 watch`) shows as `running`, and the server neither times it out nor answers it (409) unless its own engine drives it, so no node runs twice.
- **Taking the run's failure Edge drops pending waits**, as it drops other pending work: a question asked before the failover can no longer be answered or time out, and the run finishes with the reason that stopped it.
- **One thing at a time per run.** The engine queues `run`, `answer` and `timeout` per run, so an answer can't race a timeout; whichever comes second finds the node no longer waiting and does nothing.
- **An uncaught node failure takes the run's failure Edge** (decided 2026-12-10, changing [ADR 0002](0002-failure-edges.md)). (Since [ADR 0008](0008-edges-leave-on-ports.md) a node has no failure Edges of its own, so every node failure, after its retries, goes there.) Any node failure that no failure Edge of its own catches now goes to the `run` Edge, once, if its `when` holds, with the node's cause as `run.failure.kind`. The run fails as before only when there's no `run` Edge, its condition doesn't hold, or it was already taken. So a Flow has one place to tell someone that anything went wrong.

## Considered Options

- **`{ answer, timedOut }` as output, routed with `when`.** Rejected: a timeout is an outcome, like a failure, and the canvas should show it as its own kind of Edge.
- **Timers in the engine.** Rejected for now: the engine stays a library driven by events, and only the long-running server needs clocks. `fl0 run` from the CLI leaves a waiting run for the server to pick up.
- **Only uncaught timeouts go to the `run` Edge.** Rejected: a special case for one cause, where every uncaught failure deserves the same fallback.
