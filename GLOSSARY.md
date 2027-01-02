# fl0

fl0 turns a drawn diagram into a **Flow** that runs: agents, scripts and people working a ticket through to a result.

## Language

**Flow**:
A versioned graph of **Nodes** and **Edges** that does one job, such as taking a bug to a pull request.
_Avoid_: Factory, software factory, pipeline, workflow

**Node**:
One step of a **Flow**, of a fixed type: trigger, agent, script, gate, decision, store, human, subflow or end.
_Avoid_: Step, task, block

**Subflow**:
A **Flow** with `kind: subflow`, which only another Flow runs, as a child Run of a subflow **Node**. It declares its inputs on its one manual trigger and its outputs on the Flow, and the parent reads only those, such as `{{nodes.review.output.approved}}` ([ADR 0031](docs/adr/0031-a-subflow-is-a-flow-with-declared-inputs-and-outputs.md)).
_Avoid_: Child flow, sub-workflow, nested pipeline

**Queued**:
An agent **Node** that is ready to run but waiting for one of the folder's agent slots (`agents` in `fl0.yaml`). It isn't running yet, and nobody needs to answer it.
_Avoid_: Pending, blocked

**Paused**:
A **Node**, and a **Run** with nothing else going, that waits for a time rather than a person, such as its **Provider**'s usage limit to reset, and then goes on by itself ([ADR 0036](docs/adr/0036-a-wait-for-a-time-is-kept-in-the-runs-log.md)). The Run is listed as `waiting`, with the time.
_Avoid_: Sleeping, suspended, rate-limited

**End**:
The **Node** that closes a branch of a **Flow** with an outcome: succeeded, or failed with a reason. A **Run** finishes failed if any End it reached failed.
_Avoid_: Terminator, stop, finish

**Edge**:
A path from one **Node** to the next, with an optional condition and an optional limit on how often it is taken. Each end names a Node and one of its **Ports**: `from` the one it leaves on, `to` the one it arrives on.
The **error Edge** leaves the reserved `run` source on its `error` Port. It is taken, once, when the run is stopped or a Node fails after its retries.
A **timeout Edge** leaves a human Node on its `timeout` Port and is taken when nobody answers within its `timeoutMin`.
_Avoid_: Link, connection, transition

**Note**:
A markdown text box placed on a **Flow**'s canvas, with a position, a size and an optional colour, saying what a group of **Nodes** is for or why a limit was chosen. It is kept in the Flow's file and reviewed with it, but it is not part of the graph: the engine ignores it and the content hash leaves it out.
_Avoid_: Comment, annotation, sticky

**Pick**:
A human Node's way to be answered with any number of its choices, ticked as checkboxes on the canvas or replied to by number in a chat thread; the answer is a list, maybe empty. Its choices may be one `{{…}}` template that names a list, so they can change from Run to Run.
_Avoid_: Multi-select, multiple choice

**Switch**:
A decision with named cases, each with a condition. It takes the first case that holds, passing over one whose Edges have reached their limit, or else `otherwise`.
_Avoid_: Router, multi-way decision, case statement

**Port**:
One of the ways into or out of a **Node**, set by its type. Every Node has one in Port, `in`, except a trigger, which has none. The first out Port is the default. A gate has `pass` and `fail`, a decision `yes` and `no`, a **Switch** its cases, a human Node `answered` and `timeout`, an **End** no out Port, and every other type `out`. A decision in `judge` mode takes the `yes` or `no` a small model chose against its rubric. No Node has an error Port: the run has the only one, `error`.
_Avoid_: Handle, outlet

**Format**:
The number that says which shape a **Flow**'s file is written in, apart from its version, which counts saves. A Flow without one is format 1; fl0 migrates an older format when it reads the Flow and refuses a newer one.
_Avoid_: Schema version, file version

**Provider**:
The LLM an agent **Node** runs on, named by its `provider`: `claude` (the default) or `chatgpt`.
_Avoid_: Vendor, backend, model (a model is one of a provider's)

**Run**:
One execution of a **Flow**, started by its trigger and recorded as a sequence of **Events**.
_Avoid_: Job, execution, instance

**Event**:
An append-only record of something that happened in a **Run**, from which its state is rebuilt.

**Skill**:
A named set of instructions pinned to an agent **Node**, found in the worked repo first, then the **Skill library**.

**Skill library**:
The **Skills** that fl0 itself provides for any **Flow**.

**Adapter**:
A connection to an outside system that provides triggers, store operations and **Channels**, such as GitHub or the issue tracker. The `fl0` Adapter connects to fl0 itself: its **Runs**, scorecards and **Flow** versions.
_Avoid_: Integration, connector, plugin

**Channel**:
A place a human **Node** asks its question and hears the answer, such as the canvas (`ui`), a Rocket.Chat room or a ticket; the built-in `ui` channel or one an **Adapter** provides. On a chat, the answer is a reply in the question's thread.
_Avoid_: Transport, medium

**Guard policy**:
The rules on what an agent **Node** may never do during a **Run**, such as merging or pushing to main.

**Dogfood flow**:
The **Flow** that works fl0's own tickets.
