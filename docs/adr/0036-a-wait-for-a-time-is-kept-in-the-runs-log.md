# A wait for a time is kept in the Run's log and waited out by its engine

An agent that meets its provider's usage limit can't work until the limit resets, hours later, and then works as if nothing happened. Failing the Node loses the Run; retrying it at once spends its attempts on a closed door. A wait Node (FL0-142) needs the same thing: a wait nobody has to answer. Both need it to outlive the process, as a wait on a person does ([ADR 0003](0003-human-nodes-wait-durably.md)).

## Decision

- **The wait is an Event with an `until`.** For a usage limit it is `node.retrying` with `until`, `provider` and the same `attempt`, so its cost and session count as any attempt's do, and none is used up, whatever the Node's `retry` says. No reset given means one hour.
- **A Node whose last Event is such a wait is ready, and waits out what is left before it starts.** The engine sleeps until `until`, before the Node asks for an agent slot, so a waiting Node holds none. It looks at the clock every minute, as a timer stands still while the machine sleeps.
- **The Run's own engine waits, not a timer beside it.** So a child Run can wait too, which it can't on a person: its parent's subflow Node goes on waiting for it.
- **`run.waiting` with an `until` says all that is going is such waits**, and `run.resumed` that one is over. A parent Run logs both when its child does. The Run is listed as `waiting`, with `pausedUntil`; it isn't under Needs you, as nobody has to do anything.
- **Stopping `fl0 watch` lets these Runs go** rather than stopping them. Whoever gets a waiting Run's lease ([ADR 0006](0006-one-lease-per-waiting-run.md)) runs it on, and it waits only what is left. Stopping the Run itself ends the wait.
- **Triggers wait for the limit too.** While a provider's limit is in force, as the folder's Events say, the watcher starts no Run from a trigger of a Flow whose agents, or whose subflows' agents, use it. An event is handed back for its trigger to offer again; of a schedule's ticks the latest is kept. A Run started by hand starts. A limit on one model alone, such as the weekly Opus one, holds no triggers, as the provider's other models still work.

A wait Node is to log its own Event with an `until` and use the rest as it is.

## Considered Options

- **Return `waiting`, and let `HumanWaits` keep a timer.** Rejected: a child Run that returns `waiting` is stopped, and the agents that meet the limit most are in child Runs.
- **A `retry` policy with a long delay.** Rejected: every Flow would need it on every agent, the delay would be a guess, and each wait would use an attempt.
- **A table of waits.** Rejected: the log already says what each Run waits for, and a second record could disagree with it.
