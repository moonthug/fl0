---
name: draw-flow
description: Draw a new fl0 Flow from a description in words. Use when the user describes what a Flow should do ("a flow that triages new bugs and asks me when unclear") and wants it drawn, created or saved so it opens on the fl0 canvas.
---

Turn the user's description into a fl0 Flow, save it through the fl0 MCP server's tools, and give back the link that opens it on the canvas.

## Steps

1. Call the `up` tool and keep the canvas's address it returns. It is safe when fl0 is already up.
2. Call the `list_flows` tool. Pick an id for the new Flow that none of them has: short, lowercase letters, digits and dashes, starting with a letter.
3. Write the whole Flow as JSON, following the contract and the example below. Set `"version": 0`, which is what a Flow that was never saved has.
4. Call the `save_flow` tool with it.
5. If it returns an error, the Flow was not saved. Each line `- <path>: <message>` is one issue: `nodes.<id>…` and `edges.<id>…` name the Node or Edge at fault, and a number in a path is an index into a list. Fix exactly those parts, keep `"version": 0` and save again. Many messages list what is allowed, such as the adapters or Channels this server knows: choose from that list. After four saves that fail, stop and show the issues that remain rather than guess on.
6. When it saves, reply with the Flow's id, one line that outlines its Nodes in order, and the link `<canvas address>#editor-<id>`.

Draw only what was described. Where the description leaves a choice open, take the simplest one and say in the reply what you chose, rather than ask first.

## The Flow

```
{ "id", "name", "version": 0, "policy": { "budgetUsd": 5 }, "nodes": [...], "edges": [...], "notes": [...] }
```

- `policy.budgetUsd` is the most a Run may spend. An agent Node may spend $2 unless its own `budgetUsd` says otherwise, so allow for every agent Node the Run can reach.
- `workspace` is optional. Leave it out to work in the folder fl0 runs in; `{ "type": "worktree", "branch": "fix/{{run.id}}" }` gives each Run its own git worktree, and the branch may only use `{{trigger.…}}` and `{{run.id}}`.
- `runTitle` is optional, and names each Run in lists, as `"{{trigger.customer}} report"`; it may use only what the branch may. Leave it out and a Run is named after its trigger's ticket, pull request or schedule.

## Nodes

Every Node has `type`, `id` (the same rule as the Flow's id, and never `run`), `label` (a few words, shown on the canvas), and `x` and `y`. Lay the Nodes out left to right in the order a Run reaches them, 260 apart in `x`; put the branches of one Node 160 apart in `y`, so nothing overlaps when it opens.

| Type | What it does | Needs | Ports |
|---|---|---|---|
| `trigger` | Starts a Run; a Flow needs at least one, and no Edge may enter it | `source`: `manual`, `cron` (with `cron`, such as `"0 9 * * 1-5"`, and optionally `catchupMin`, the minutes back a tick missed while `fl0 watch` was down is still made up) or `adapter` (with `adapter`, `event` and `config`, an object of strings). Optionally `overlap`, for when an event or tick arrives while the last run for its ticket or cron trigger is still going: `skip` (the default) drops it, `queueLatest` keeps the newest and runs it when that run ends, `cancelRunning` stops that run, as `fl0 stop` does, and runs the new one | `out` |
| `agent` | Claude does a piece of work | `prompt`, and `output`: a JSON Schema of what it must finish with | `out` |
| `script` | Runs a command | `cmd`: a list of strings, the program then its arguments | `out` |
| `gate` | Runs a command as a check | `cmd`, as for a script | `pass` when it exits 0, `fail` otherwise |
| `decision` | Chooses one way | `mode`: `expr` with `expr`, a JSONata expression; `judge` with `rubric`, a question for Claude to judge; or `switch` with `cases`, a list of `{ "id", "when" }` checked from the top, each `when` a JSONata expression | `yes` when the result is truthy, `no` otherwise; a `switch` has each case's `id`, then `otherwise`, and every one needs an Edge |
| `store` | Reads from or writes to another system | `adapter`, `op`, and `args`, an object of strings | `out` |
| `human` | Asks a person and waits for the answer | `channels`, `question`, `timeoutMin`; `options` to limit the answer | `answered`, and `timeout` when no answer came in time |
| `subflow` | Runs another Flow as a child Run, and outputs its result. The child Flow can't wait on a person: a child Run that reaches a human Node is stopped and fails this node. Child Runs spend this Run's budget | `flow`: that Flow's id; `input`: what the child is triggered with; `each`: a list to run it once per item of, read in `input` as `{{item}}` | `out` |
| `end` | Closes its branch | Nothing; `outcome` is `succeeded` unless set to `failed`, and `reason` says why | None |

- **"ask me"**, "check with me" or "get approval" in a description means a human Node. Use `"channels": [{ "type": "ui" }]`, which asks on the canvas, unless the user names another Channel. Without `options` the answer is free text; `{ "kind": "choice", "choices": ["ship", "hold"] }` offers choices. Its output is `{ "answer": … }`.
- A trigger with source `manual` starts when someone asks, with whatever data they give. Use it unless the description says when the Flow should start by itself.
- Give an agent Node's `output` schema a property for everything a later Node reads, and list them in `required`. An agent Node may pin `skills`, but only ones the server knows: leave them out unless the user names one.
- An agent, script, gate or store Node may take `"retry": { "maxAttempts": 3 }` to try again when it fails.

## Edges

An Edge is `{ "id", "from": { "node", "port" }, "to": { "node", "port" } }`: each `node` is a Node id, `from.port` is the Port it leaves on (the table above), and `to.port` is always `in`, the one way into every Node but a trigger.

- Every Node but an End needs an Edge out, and every branch closes on an End. Give each Port of a gate, decision and human Node an Edge, so no outcome is left without a way on.
- No Node has an error Port. When a Node fails after its retries, or the Run's budget is spent, the Run takes its one error Edge: `{ "id": "on-error", "from": { "node": "run", "port": "error" }, "to": { "node": "failed", "port": "in" } }`, where `run` is a reserved source and not a Node. Add it, to an End with outcome `failed`.
- An Edge that goes back to an earlier Node makes a loop, and needs `"maxTraversals": 3` (or another limit) so the loop ends.
- `when` is optional: a JSONata condition on top of the Port, reading the `from` Node's result as `output`.

## Notes

`notes` is optional: sticky notes on the canvas that tell a reader why the Flow is drawn as it is. A note is `{ "id", "x", "y", "width", "height", "text" }`, with `text` in markdown and an optional `color`: `yellow`, `blue`, `green`, `red`, `purple` or `grey`. A note with no `color` is drawn yellow. Its `id` must be unique among the notes, and may match a Node's.

- Frame each group of four or more Nodes that do one job together with a note that says what the group is for. Size it to cover its Nodes: start 40 left of and 80 above the first, and end 40 past the last, allowing 220 for a Node's width and 80 for its height.
- Put a note beside any limit, model choice or loop bound you chose on purpose, such as a `maxTraversals`, a `budgetUsd` or a human Node's `timeoutMin`, saying why.
- Notes don't change what the Flow does: the engine ignores them, and they are not part of the graph's hash.

## Reading earlier results

Text fields (an agent's `prompt`, a human's `question`, a script's `cmd` parts, a store's `args`, an End's `reason`) may hold `{{…}}` templates: `{{trigger.<field>}}` for the data the Run started with, `{{nodes.<id>.output.<field>}}` for what an earlier Node finished with, `{{run.id}}`, and `{{run.failure.reason}}` after the error Edge. A decision's `expr` reads the same data without the braces: `nodes.triage.output.clear`.

## Example

"A flow that triages new bugs and asks me when unclear" is this Flow:

```json
{
  "id": "bug-triage",
  "name": "Bug triage",
  "version": 0,
  "policy": { "budgetUsd": 5 },
  "nodes": [
    { "type": "trigger", "id": "new-bug", "label": "New bug", "source": "manual", "x": 0, "y": 0 },
    {
      "type": "agent",
      "id": "triage",
      "label": "Triage the bug",
      "prompt": "Triage this bug report.\n\nTitle: {{trigger.title}}\n\n{{trigger.body}}\n\nSay how severe it is and which part of the product it is in. If the report does not say enough to decide, set clear to false and write the one question whose answer would settle it.",
      "output": {
        "type": "object",
        "properties": {
          "clear": { "type": "boolean", "description": "whether the report says enough to triage" },
          "severity": { "type": "string", "enum": ["low", "medium", "high"] },
          "area": { "type": "string" },
          "question": { "type": "string", "description": "what to ask when the report is unclear" }
        },
        "required": ["clear", "severity", "area", "question"]
      },
      "x": 260,
      "y": 0
    },
    { "type": "decision", "id": "is-clear", "label": "Clear?", "mode": "expr", "expr": "nodes.triage.output.clear", "x": 520, "y": 0 },
    { "type": "human", "id": "ask", "label": "Ask me", "channels": [{ "type": "ui" }], "question": "{{nodes.triage.output.question}}", "timeoutMin": 1440, "x": 780, "y": 160 },
    { "type": "end", "id": "triaged", "label": "Triaged", "reason": "{{nodes.triage.output.severity}} severity, in {{nodes.triage.output.area}}", "x": 1040, "y": 0 },
    { "type": "end", "id": "unanswered", "label": "No answer", "outcome": "failed", "reason": "nobody answered: {{nodes.triage.output.question}}", "x": 1040, "y": 160 },
    { "type": "end", "id": "failed", "label": "Failed", "outcome": "failed", "reason": "{{run.failure.reason}}", "x": 1040, "y": 320 }
  ],
  "edges": [
    { "id": "new-bug-triage", "from": { "node": "new-bug", "port": "out" }, "to": { "node": "triage", "port": "in" } },
    { "id": "triage-is-clear", "from": { "node": "triage", "port": "out" }, "to": { "node": "is-clear", "port": "in" } },
    { "id": "is-clear-yes", "from": { "node": "is-clear", "port": "yes" }, "to": { "node": "triaged", "port": "in" } },
    { "id": "is-clear-no", "from": { "node": "is-clear", "port": "no" }, "to": { "node": "ask", "port": "in" } },
    { "id": "ask-answered", "from": { "node": "ask", "port": "answered" }, "to": { "node": "triaged", "port": "in" } },
    { "id": "ask-timeout", "from": { "node": "ask", "port": "timeout" }, "to": { "node": "unanswered", "port": "in" } },
    { "id": "on-error", "from": { "node": "run", "port": "error" }, "to": { "node": "failed", "port": "in" } }
  ],
  "notes": [
    { "id": "triage-group", "x": -40, "y": -80, "width": 1040, "height": 400, "text": "**Triage**: decide how severe a bug is and where it lives, and ask only when the report can't say." },
    { "id": "ask-timeout", "x": 780, "y": 340, "width": 220, "height": 100, "color": "blue", "text": "Waits a day (1440 min) for an answer, so a question asked overnight is still seen." }
  ]
}
```

The reply for it: `bug-triage` saved: New bug → Triage the bug → Clear? → (no) Ask me → Triaged, with the link `<canvas address>#editor-bug-triage`.
