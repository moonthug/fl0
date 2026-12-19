# A Run's limits come from its own log

The engine read a Run's spend and retry limits straight from its Flow: `policy.budgetUsd`, each agent Node's `budgetUsd`, and each Node's `retry.maxAttempts`. To give one Run a bigger budget, or another try at a Node, someone had to edit the Flow, and that changed every Run after it too.

## Decision

- **A `run.limits` event in the Run's log sets limits for that Run alone.** It carries any of a Run budget (`budgetUsd`) and, for each Node by id, a `budgetUsd` and a `maxAttempts`, with `by` naming who set them.
- **The limits in force are the Flow's with every `run.limits` event applied in log order.** A later event wins field by field: one that sets only `build`'s `maxAttempts` leaves an earlier Run budget and `build`'s budget as they were. `RunState` works them out, and the engine reads them from there wherever it read the Flow's: the run-budget check, whether a retry is affordable, whether a Node may start, what it is offered, how many attempts it gets, and how far the Run went over.
- **An unset `reserveUsd` is 10% of the budget in force**, not of the Flow's, so a bigger budget keeps a reserve in proportion.
- **Attempts given to a Node with no retry policy get a default one.** It has the schema's defaults and also retries the Node type's own failure kind, such as `script` for a script or gate. Without that, a script's failures wouldn't match the default causes and the attempts would do nothing.
- **The executor is handed the Node and the policy with the limits in force.** It reads `node.budgetUsd` and `ctx.policy.budgetUsd` as before and doesn't know an override exists, so the agent executor didn't change.
- **`fl0 run` sets them with `--budget`, `--node-budget node=usd` and `--attempts node=n`.** It logs one `run.limits` event straight after `run.started`, before the engine first reads the Run. It refuses, before the Run starts, a Node the Flow doesn't have, a budget that isn't a positive number, attempts that aren't a whole number of 1 or more, a budget on a Node that isn't an agent, and attempts on a Node type with no retry.
- **`fl0 replay` replays a Run under the limits it was given.** It copies the recorded `run.limits` events into the replay's log, so a budget the Run was given stops the replay where it stopped the Run. It leaves out each Node's `maxAttempts`: a recorded failure is the Node's last attempt, so a retry would use up the Node's next recorded result.
- **No ceiling on the values.** The person starting the Run decides what it may spend.

## Why this is hard to reverse

Runs carry these events from now on. Replay, a restart and `fl0 runs` read a Run's limits from its log, so a Run started with `--budget 40` must still read as having had $40 for as long as it is kept. Taking the event away, or changing how events merge, would change what past Runs say they were allowed.

## Considered Options

- **Pass the limits to `engine.run` as arguments.** Rejected: a Run resumed after a restart, or by another process, would lose them. The log is what every engine reads a Run from.
- **Store a changed copy of the Flow for the Run.** Rejected: it hides what was overridden and by whom, and a later change to the limits (FL0-162) would need another copy.
- **Replace the limits whole with each event.** Rejected: changing one Node's attempts would mean restating every other limit.
