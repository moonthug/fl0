# Ready nodes run side by side, with a cap on agent nodes

The engine ran one node at a time: each pass of its loop took the first ready node and waited for it. A Flow that fans out, such as two reviewers reading the same change, paid for each branch in turn, though nothing in one branch waits on the other.

## Decision

- **Every ready node starts at once.** Each pass of the run loop starts all the nodes that are ready and not already running, then waits for whichever settles first. An all-join still waits for every edge into it.
- **At most `policy.maxAgents` agent nodes run at once, 2 by default.** Each agent node starts a Claude Code process, so a wide fan-out is held back: further agent nodes stay ready and take a slot as one frees, in the Flow's order. Only agent nodes count; scripts, gates, judge decisions and the rest are not capped.
- **A node's result that ends the run waits for its siblings.** A failure, or a result no edge matches, is not applied to the run at once. The engine first stops the nodes running beside it and waits for their last events, then finishes the run or takes its `error` edge. So nothing is logged after `run.finished`, and everything the siblings logged comes before `run.failed-over`, which drops it as pending work. The first node to end the run decides how; what a sibling's result would have done to the run is dropped.
- **Stop and let-go wait for the running nodes too.** A stopped run records each running node's failure before it finishes. A run let go logs nothing for them, so each is still at `node.started` and the next engine runs it again.
- **A run waits on a person only when nothing is running.** A question asked beside a running branch leaves the run going until that branch is done.
- **Nodes started together are offered the same remainder of the budget.** The reserve covers the overshoot, as it does an agent's last turn. A run out of budget lets what is running finish before it stops, whether a ready node or a node's retry is what found too little left; it starts nothing new meanwhile.

## Considered Options

- **One cap for every node type.** Rejected: a script or gate is cheap to run beside others, and what needs holding back is the Claude Code processes.
- **A cap for the whole engine, across runs.** Rejected for now: `policy.maxRuns` already bounds the runs a Flow has going, and a per-Flow cap sits in the policy beside it.
- **Apply a failure at once and let siblings finish in their own time.** Rejected: their events would land after `run.finished`, or after `run.failed-over`, where a late result would read as new work on the fallback path.
- **Split the offered budget between the nodes started together.** Rejected for now: it starves a branch that needs more than its share, and the reserve already covers one turn of overshoot.
