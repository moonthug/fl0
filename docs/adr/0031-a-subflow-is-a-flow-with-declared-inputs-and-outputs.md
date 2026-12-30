# A Subflow is a Flow with declared inputs and outputs

Status: Proposed

A subflow Node runs another Flow as a child Run. Ticket to PR now runs three: `build-and-gates`, `pr-publish` and `pr-review`. Nothing in a Flow says it is only meant to run as a child, so the rules for one are checked late or not at all:

- **Its trigger** could be a cron or an adapter one. That is only warned about.
- **`workspace: inherit`** fails only when someone starts the Flow on its own.
- **A human Node** is allowed, but the child Run is stopped when it reaches one.
- **Its output** is every Node's output, keyed by Node id. A parent reads `nodes.review.output.output.post-review.approved`, so renaming a Node in the child breaks the parent, and nothing catches it.

Two choices are hard to reverse once Flows depend on them: how a Flow says it is a Subflow, and what a parent gets back from one.

## Decision

- **A Flow says what it is with `kind`:** `flow` (the default) or `subflow`. The field is optional, so no Flow needs migrating. Telling a Subflow apart by whether a subflow Node uses it was rejected: the rules would then change when an unrelated Flow changed.
- **A Subflow's inputs are its manual trigger's `inputs`** ([FL0-258](https://github.com/moonthug/fl0/pull/200)). It has exactly one trigger, which is manual and declares them. A separate input Node or Flow-level field would duplicate what the trigger already holds.
- **A Subflow declares its outputs at the Flow level:** `outputs`, a list of `{ key, type, description?, value }`. `value` is a `{{…}}` template over the child Run. Outputs per End Node were rejected: they could differ by ending, but they are harder to type, check and show in one place.
- **A parent reads a Subflow's outputs directly,** such as `{{nodes.review.output.approved}}`. When the child succeeds, the subflow Node's output is the object its `outputs` produce, each converted to its type. A child that doesn't declare `kind: subflow` keeps today's `{ runId, status, output: { <node>: … } }`, so existing Flows run unchanged.
- **The rules are errors in `validateFlow`, not Run-time surprises.**
  - A Subflow has exactly one trigger, manual with `inputs`. It has no human Node, and each output's `value` names Nodes it has.
  - Only a Subflow may use `workspace: inherit`.
  - A subflow Node may only run a Subflow (or a Flow without `kind`, until our own are converted), and its `input` gives every required input and only declared ones.
- **A Subflow is never started by a trigger.** `fl0 watch` doesn't watch it, and the Flows page's on/off switch doesn't apply to it. Start Run and `fl0 run` may still start one without `inherit` to test it, with its inputs. One with `inherit` needs a parent's worktree, so they refuse it.

## Consequences

- **Converting our Flows:** `build-and-gates`, `pr-publish` and `pr-review` become Subflows with declared inputs and outputs, and Ticket to PR and Bug to PR read `nodes.review.output.approved` in place of `nodes.review.output.output.post-review.approved`. This is done by hand, since fl0's own Runs can't edit `flows/`.
- **The canvas can show a Subflow's interface:**
  - The Flows page lists Subflows apart, with the Flows that use them.
  - A subflow Node's `input` becomes a typed form built from the child's inputs.
  - Its outputs join the template autocomplete.
- **Output types are checked when the child finishes.** A value that doesn't convert fails the subflow Node with cause `subflow`. A child can't hand back a shape its parent doesn't expect.
- **Old-style children:** a subflow Node can still run a Flow without `kind`, and gets today's output shape. Once our Flows are converted, a later change can make `kind: subflow` required, which needs no migration: it only adds an error.
