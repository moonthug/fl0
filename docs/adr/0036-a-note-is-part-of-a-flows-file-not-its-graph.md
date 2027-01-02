# A note is part of a Flow's file, not its graph

A Flow needs somewhere to say why it is drawn as it is: what a group of Nodes is for, or why a loop stops at three. A Node's label is too short for that, and a comment in a PR is lost once it merges.

## Decision

- **A Flow has an optional `notes` list.** A note is `{ id, x, y, width, height, text, color? }`: a markdown text box placed on the canvas. With no `color` it is drawn yellow. Two notes may not share an id; a note may share a Node's id, as they are separate lists.
- **Notes live in the Flow's file** ([ADR 0017](0017-a-flows-file-is-what-runs-the-database-is-its-history.md)), so a note is reviewed in the same PR as the change it explains, and a save from the canvas keeps them.
- **Notes are not part of the graph.** `canonicalFlow` drops them, as it drops layout, so a save that changes only notes is the same graph and keeps its content hash ([ADR 0018](0018-a-run-names-the-graph-it-ran-by-its-content-hash.md)). The engine never reads them.
- **`notes` is an optional field, so it needs no migration and `format` is unchanged** ([ADR 0014](0014-a-flow-records-its-format-and-migrates-on-load.md)). Every existing Flow's hash is unchanged.
- **The diff reports notes apart from the graph.** `diffFlows` gives `notes` added, removed and changed, with a changed note's text as hunks; a note moved or resized is layout, as `note:<id>`. `same` still means the same graph, and `notesSame` says whether the notes changed, so `fl0 flows diff` lists a notes-only change rather than saying there are none, and the fl0 adapter's `flowVersions` op returns both. The Versions page does the same: a Notes card counts the notes added, removed and changed, the change table lists each with a changed note's text diff, and a moved note is counted apart from the Nodes.

## Considered Options

- **Keep notes in the database beside the Flow.** Rejected: they would not be reviewed with the change, and a Flow copied by its file would lose them.
- **Make notes part of the graph.** Rejected: rewording a note would then name a new graph, and split a version's Runs in the scorecard for a change that can't alter what a Run does.
- **Hang notes off Nodes.** Rejected: a note that frames a group of Nodes belongs to none of them, and a note should outlive the Node it sits beside.

## Consequences

- A Flow file can explain itself on the canvas; drawing notes there is a later change.
- A Run's path can't depend on a note, so tooling that writes notes, such as the draw-flow skill, can't change what a Flow does.
