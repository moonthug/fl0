# One lease per waiting run, and answers through a mailbox in fl0.db

`fl0 serve` and `fl0 watch` both run Flows on the same `fl0.db`, and either can leave a run waiting on a person. Someone has to arm its deadline, take its answer and resume it, across restarts, and never two processes at once, or its nodes would run twice. The canvas talks only to `fl0 serve`, so an answer to a run the watcher looks after has to reach the watcher somehow.

## Decision

- **One shared module.** `HumanWaits` (`apps/server/src/waiting.ts`) looks after waiting runs for both commands: it arms each waiting node's deadline, applies answers, and picks runs up again after a restart. Channel listeners for a waiting node will start and stop there too.
- **One lease per run.** A row in `run_leases` (run id, owner process, expiry) says which process acts on a run. The owner renews it on every tick (every 2 s, lease 30 s) while it lives. Only the holder answers, times out or resumes the run; a timer that fires checks it still holds the lease first. A process takes the lease when it starts a run or finds a waiting run nobody live holds, so a lease that lapses because its process died goes to the next one. A run that finishes gives its lease back, and so does a process that stops cleanly, while the run stays `waiting` in `fl0.db`. Owner ids are per process (`watch:<pid>:<random>`), so a restarted watcher doesn't know which runs were its own: it adopts every waiting run nobody live holds, including ones `fl0 serve` or `fl0 run` left.
- **Answers through a mailbox.** `POST /api/runs/:id/answer` applies the answer itself when serve holds, or can take, the run's lease. When another live process holds it, serve records the answer in `run_answers` and replies 202 with `{ queued: true, owner }`; the holder takes it on its next tick, once, in a transaction, and resumes the run. Serve refuses with 409 only when nobody live holds the lease and it can't take it either. `fl0.db` stays the only link between the processes.
- **Stopping ends what's going, not what waits.** A process that stops aborts the runs it is driving, including ones it resumed after an answer or a timeout, and waits for them to end before it gives their leases back, so no run is left `running` with nobody driving it. Runs waiting on a person are untouched.
- **A waiting run holds no ticket.** For the watcher a run that waits has ended its `engine.run`, so it frees its ticket's slot, and a new trigger for that ticket starts a run.

This replaces [ADR 0003](0003-human-nodes-wait-durably.md)'s "the server takes over only runs left waiting": a waiting run belongs to whichever process holds its lease, server or watcher.

## Considered Options

- **Forward the answer over HTTP to the watcher.** Rejected: the watcher would need a listening port and its address in the lease, and an answer would be lost whenever the watcher is unreachable, which is exactly when it restarts.
- **Hand the lease over to serve.** Rejected: asking the holder to give up the lease needs the same messaging between processes as a mailbox, and the handover races with the holder's own deadline timers.
