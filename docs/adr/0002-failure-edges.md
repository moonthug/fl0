# Failure Edges route failures through the Flow

Nodes no longer have failure Edges, and a branch ends at an End ([ADR 0010](0010-every-branch-ends-in-an-end.md)): since [ADR 0009](0009-edges-leave-on-ports.md), an Edge leaves on a port, no node has an error port, and a failed node retries and then goes to the run's `error` Edge. The run Edge below is that `error` Edge.

A failed node used to end its run. Now an Edge can carry `on: "failure"`, and a node that fails takes its failure Edges instead, the way Step Functions' `Catch` or n8n's error output do. Every decision stays in the graph, as an Edge with a JSONata `when`, rather than in engine settings.

## Decision

- **`on` is optional on an Edge**, and a missing value means `"success"`, so existing Flows keep their shape. A node takes only the Edges for its outcome: success Edges never fire from a failure, nor failure Edges from a success.
- **A failure's `output` is `{ reason, kind }`**, for the Edge's `when` and for the next node's `{{nodes.<id>.output.…}}`. `kind` is the executor's `cause`: `script` for script and gate nodes, `adapter` for store nodes, `agent:<SDK stop reason>` or `agent` for agents. A failure the executor threw, or a node type with no executor, gets its type's kind, so `kind` is always set.
- **A store node whose op refuses has kind `adapter:refused`**, added later: the op says retrying can't change the answer, such as opening a PR for a branch with no commits ahead of its base. The default `retry.on` lists `adapter` but not `adapter:refused`, so the node fails once.
- **No failure Edge, or none whose `when` holds, fails the run** with the node's reason, as before. (Since [ADR 0003](0003-human-nodes-wait-durably.md), it first takes the `run` Edge, once, if there is one.) A node that takes a failure Edge doesn't fail the run: it finishes `succeeded` if the fallback path does.
- **`run` is a reserved source** for one failure Edge that the run takes when it is stopped: its budget spent (`run:budget`) or an Edge at its `maxTraversals` limit (`run:max_traversals`). No node may be called `run`. Templates read it as `{{run.failure.reason}}` and `{{run.failure.kind}}`.
- **The `run` Edge is taken once.** Taking it drops the work the run had pending, lifts the budget gate so the fallback isn't stopped by the same budget (agent nodes there get `remainingUsd` 0), and the run still finishes with the status and reason that stopped it. A second stop on the fallback path finishes the run.
- **The canvas draws `run` as a fixed marker** under the Flow's bottom-left corner, so the `run` Edge is visible, selectable and can be drawn by dragging from it. The Edge runs below every node and enters its target from beneath, so it crosses none. The marker is not a node of the Flow: it can't be moved or deleted, and nothing saves its position.
- **A failure Edge at its `maxTraversals` limit is a run-level stop**: the run takes its `run` Edge as `run:max_traversals`, or ends `stuck`, with the node's own reason first in the run's reason.
- Validation rejects failure Edges from triggers, and `maxTraversals` covers failure Edges like any other.

## Considered Options

- **A per-node `onError` setting** (n8n's "continue"). Rejected: it puts a routing decision outside the Edges.
- **Finishing a failed-over run `succeeded`.** Rejected: the run didn't do its job, and its status should say so; the fallback is there to tell someone.
