# A Node attempt records its resolved input

`node.started` held only the Node's id, so nobody could see what an attempt was given: the prompt after its `{{…}}` templates were filled in, the command it ran, the question it asked. The Input tab of a Node attempt (`docs/designs/node-attempt/`) needs that, traced back to where each value came from.

## Decision

- **Every attempt's `node.started` carries its `input`.** For each of the Node's template fields (an agent's prompt, each part of a command, a Store's args, a Human question, its choices and form labels and its channel settings, a judge's rubric, a subflow's input, an End's reason) it records the template, the filled-in value, and each `{{ref}}` with its own value. A Decision's JSONata `expr` is recorded as written. It also holds the Node's settings as its executor is handed them, with the limits in force for the Run (an agent's model, tools, skills, budget, provider, turns and session, its `maxAttempts`, the Run's workspace type), and the names of the env a process Node runs with: what fl0's environment passes on, the git config and App identity names every process Node gets, `CODEX_HOME` and `CODEX_API_KEY` for a ChatGPT agent, and, for a script or gate, `FL0_RUN_ID` and `FORCE_COLOR`. A subflow run once per item leaves `{{item…}}` and `{{index}}` as written, since each child Run fills them in for itself. Each attempt records its own, from the Run as it stands when that attempt starts, so a second visit shows the feedback the first got.
- **The engine builds it, not the executors.** It knows the Node's config and the Run's data, which is all the input is made from, so one module (`packages/engine/src/node-input.ts`) covers every Node type. `executors/agent.ts` and the guards are protected in ticket-to-pr Runs, so they stay untouched.
- **It is masked when written, not only when read.** The engine masks it with the same `maskSecrets` and `maskDeep` the server reads the event log through, now in `@fl0/graph`, and `fl0 serve`, `run` and `watch` hand it fl0's configured secret values. The Run's data is masked before the templates are filled in, so a value under a secret's name, such as `trigger.password`, or inside an object a ref names, is hidden even when the masker doesn't know its value, be it text, a number or a list. A field named as a secret, such as a Store's `password` arg or a channel's `authToken`, is recorded as `****` with its refs' values, and a ref's value is masked wherever the filled-in field masks it, as after `PASSWORD=`. A secret in a ticket or trigger payload never reaches the database. Env is recorded as names only, never values.
- **The field is optional.** Runs from before this have no `input`, and nothing that reads them treats that as an error.

## Consequences

- The input is what the templates filled in to, not what an executor did with it afterwards, such as the skills or system prompt an agent adds.
- A secret added to fl0's config later is masked on read in Runs recorded earlier, but stays as written in the database.
- The event log grows by each attempt's filled-in templates; a long prompt is recorded once per attempt.
