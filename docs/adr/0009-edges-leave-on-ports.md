# Each node type has a fixed set of ports, and an Edge names the one it leaves from

An Edge's meaning used to be spread over `on` (`success`, `failure`, `timeout`), free JSONata in `when` (`output = false`, `output.exitCode != 0`) and the canvas guessing which side of a decision an Edge belonged to. The engine, the canvas and validation each had to read it in their own way. This puts one port catalogue in `@fl0/graph` for all of them, and changes [ADR 0002](0002-failure-edges.md) and [ADR 0003](0003-human-nodes-wait-durably.md): nodes no longer have failure Edges.

## Decision

- **Each node type has a fixed list of out ports, and the first is its default.** trigger, agent, script, store and subflow have `out`. A gate has `pass` and `fail`, and a decision has `yes` and `no` (`yes` when the output is truthy in JSONata's `$boolean` sense). A human node has `answered` and `timeout`. The reserved `run` source has one port, `error`. The catalogue is `PORTS` and `RUN_PORTS`, read through `portsOf` and `portOf`.
- **An Edge names its port in `port`**, which replaces `on`. Validation refuses a port the source's type doesn't have, and names the ones it does. An Edge from `run` takes only `error`.
- **No node type has an error port.** A failed node retries per its retry policy, then goes to the run's `error` Edge, once, with its cause as `run.failure.kind`. With no `error` Edge, or one whose `when` doesn't hold, the run fails, as before. A node's `on: "failure"` Edge is refused: "a node has no error port; give it a retry policy, or handle failures on the run's error port".
- **Flows saved before ports are upgraded on parse**, as human nodes' old `channel` is. `from: "run", on: "failure"` goes to `error`, and `on: "timeout"` to `timeout`. A decision Edge goes to `yes` when its `when` is `output = true` or missing, and to `no` when its `when` is `output = false`, `not output`, `$not(output)` or `output != true` (which matches `$boolean` only for a boolean output: a truthy string would take that Edge). A gate Edge goes to `pass` or `fail` when its `when` is `output.exitCode = 0` or `!= 0`. Every other Edge goes to its source's default port. A saved Flow then has `port` on every Edge and never `on`.
- **A guessed port is marked and warned of.** When a decision or gate Edge's `when` can't say which port it means, the upgrade puts it on the default port and saves `guessed: true`. `validateFlow` returns a warning, not an error, until someone sets the port by hand, so the Flow still loads. A gate Edge with no `when` is not marked: today it is taken on pass and fail alike, so whoever sets explicit ports must decide it on purpose.
- **`when` stays as it was until the engine follows ports** (FL0-109). The engine still picks branches by `when`, and treats an Edge without one as always taken. Dropping the `when` a port makes redundant now would make every decision and gate take both branches.

## Considered Options

- **Keep failure Edges on nodes, as an `error` port per node.** Rejected: a retry policy and the run's `error` port cover what they did, with one place in a Flow to hear that anything went wrong.
- **Drop `when` now and have the engine read the port as a condition.** Rejected for now: some runs would change slightly. Keeping `when` lets this change land without changing any run.
- **Leave the default port off saved Edges.** Rejected: every Edge names its port, so readers don't have to know each type's default.
