# Every branch of a Flow ends in an End, and a run finishes with the worst outcome its Ends give

A branch used to stop wherever its last node had no edge out, and nothing said whether that was a success. Flows faked it: `fl0-pr-merge` ended on decisions whose `expr` was a constant string (`ignore`, `no-ticket`), and `fl0-ticket-to-pr` gave up after three questions by letting an edge run out of `maxTraversals`, which failed the run over to its `error` port and ended it `stuck`. Together with [ADR 0009](0009-edges-leave-on-ports.md) this replaces the node-level half of [ADR 0002](0002-failure-edges.md): a node's result picks its port, a failure retries and then goes to the run's `error` port, and an End says how a branch went.

## Decision

- **An End is a node type with an outcome**, `succeeded` (the default) or `failed`, and an optional `reason`, which may hold `{{…}}` templates. It has an `in` port and no ports out, so validation refuses an edge leaving it.
- **A run finishes with the worst outcome among the Ends it reached.** Any `failed` End fails the run, with the reason of the first one reached; otherwise the run succeeds. Parallel branches each run to their own End first. A run stopped, or failed over through the run's `error` port, keeps the status that gives it.
- **A node other than an End with no edge out is a validation error**: "x has nowhere to go; add an End". Every branch says how it went, and the canvas marks a dead end as it marks other errors. A Flow can't be saved until each of its branches ends.
- **A loop is bounded by its Edge's `maxTraversals`, and running out of it fails the Run** (`run:max_traversals`, through the Run's `error` port if it has one). A Flow doesn't count its own rounds in `when` guards to steer to an End: the limit lives in one place, where a retry and the Run's limits can read it. Catching that failure inside the Flow is left to error boundaries. (Amended by FL0-267: this replaced "a loop that gives up says so with an End", which had Flows repeat the limit in `traversals` guards.)

## Considered Options

- **Keep dead ends as a warning.** Rejected: a warning is easy to leave, and a Flow that stops without saying how it went is what this fixes.
- **Let a run's status come from the last node to finish.** Rejected: with parallel branches the last node is a race, and a side branch, such as linking a PR on its ticket, would decide the run.
- **Have the engine expose how often an edge was taken, for the give-up decision to read.** Rejected for now: a counter node does it in the Flow, where it shows on the canvas, without a new kind of run data.
