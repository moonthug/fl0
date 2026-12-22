# Flows read fl0 through an Adapter

A Flow that looks after other Flows, such as one that explains a failed Run, had to shell out to `fl0 scorecard` or call the API from a script. fl0 now has an Adapter of its own, `fl0`, so its Runs, scorecards and versions are store ops, and a Run ending is a trigger, like anything on GitHub or the tracker.

## Decision

- **It lives in `apps/server`, not `packages/adapters`.** It reads the event log and the scorecard, which the other Adapters know nothing of.
- **A trigger never fires on a Run its own Flow set going.** That is more than the Flow's own Runs. It covers a child Run, a Run the Flow retried, and a Run started by the ending of one of the Flow's Runs, at any remove. Two Flows that listen to each other would otherwise start each other for ever. A retry made by a person clears what came before it. Triggers are told which Flow is listening so they can apply this.
- **Each ending fires once.** The trigger's memory holds how far it has read the event log, and the endings it still owes a Run. A restart, a switched-off Flow or a stopping watcher therefore loses none. A Flow that has no use for old endings, such as one that comments on them, sets `maxAgeMin`. A Run that is retried and ends again has a new ending.
- **No person leaves the Adapter.** A Run's reason is given only as one of the endings Flow stats counts, and its subject only as a ticket key, pull request number or schedule. Who saved a version, and their note, are left out. The output of a failed Node, or of a gate that didn't pass, and a version diff are free text, so secrets, email addresses and every name the Run or Flow records are replaced in them. An agent that has read a Run may quote more than it was given, so the `redact` op does the same to what a Flow is about to post.
- **`retryRun` runs only under `fl0 watch` and `fl0 serve`.** The process that retries a Run drives it to its end, and `fl0 run` ends with its own Run. `run.retried` carries the key of the store Node visit that asked, so a repeated attempt finds the retry already made.
- **`flowStats` gives what `GET /api/flows/stats` gives.** Both call the same function, so a Flow and the canvas read the same figures. The op also replaces the names in a Flow's name and trigger, such as whose tickets it takes.
- **`setFlowEnabled` uses the Flow's own switch ([ADR 0023](0023-a-flows-switch-belongs-to-its-folders-fl0.md)).** `by` names the Flow and Run that asked, as `Flow doctor, Run <id>`. A Flow already switched that way is left as it was, so the record still says who did it.

## Consequences

- A Flow that retries a Run isn't told how that retry ended. It can read the Run later with `readRun`.
- A name that appears only in prose, in no field that names a person, can't be recognised and would stay in a Node's output.
