# fl0

fl0 turns a drawn diagram into a **Flow** that runs: agents, scripts and people working a ticket through to a result.

## Language

**Flow**:
A versioned graph of **Nodes** and **Edges** that does one job, such as taking a bug to a pull request.
_Avoid_: Factory, software factory, pipeline, workflow

**Node**:
One step of a **Flow**, of a fixed type: trigger, agent, script, gate, decision, store, human or subflow.
_Avoid_: Step, task, block

**Edge**:
A path from one **Node** to the next, with an optional condition and an optional limit on how often it is taken.
A **failure Edge** (`on: "failure"`) is taken when its Node fails. One from the reserved `run` source is taken, once, when the run is stopped or a Node fails with no failure Edge of its own to catch it.
A **timeout Edge** (`on: "timeout"`) leaves a human Node and is taken when nobody answers within its `timeoutMin`.
_Avoid_: Link, connection, transition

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
A connection to an outside system that provides triggers, store operations and **Channels**, such as GitHub or the issue tracker.
_Avoid_: Integration, connector, plugin

**Channel**:
A place a human **Node** asks its question and hears the answer, such as the canvas (`ui`), Matrix or a ticket; the built-in `ui` channel or one an **Adapter** provides.
_Avoid_: Transport, medium

**Guard policy**:
The rules on what an agent **Node** may never do during a **Run**, such as merging or pushing to main.

**Dogfood flow**:
The **Flow** that works fl0's own tickets.
