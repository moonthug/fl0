# A switch decision names its own ports

A decision had only `yes` and `no`, so any choice between three or more ways was written as a `when` on each of several Edges leaving the same Node. The canvas shows a `when` only once its Edge is clicked, each one repeated part of the others' logic, and a loop's limit was written three times: in `maxTraversals`, as `traversals < n`, and as `traversals >= n` on the Edge that gives up. This changes [ADR 0009](0009-edges-leave-on-ports.md), under which a Node's type alone fixed its ports.

## Decision

- **A decision has a third mode, `switch`, with `cases`: a list of `{ id, when }`.** Each case's id is a port, in order, followed by `otherwise`. `portsOf` takes the Node, not its type, and every reader of ports goes through it.
- **The first case that holds is taken, and only that one.** A `when` is JSONata over the Run, true in the `$boolean` sense, as for `expr`. The output is `{ choice }`.
- **A case whose Edges have all reached their `maxTraversals` is passed over.** So the limit on a loop's Edge is all it needs: once used up, the switch moves on to the next case that holds, or `otherwise`. On any other Node, needing an Edge past its limit still ends the Run as stuck.
- **Replaying a Run makes its boolean and switch decisions again**, where it used to reuse their recorded answers. Conditions now live there, not on Edges, so this is how a changed one shows. A judge keeps its recorded answer, as asking again costs money.
- **Every case and `otherwise` needs an Edge.** A way out that leads nowhere would end its branch without a word, so validation refuses it.
- **It is drawn as a card with a row per case**, as a diamond has no room for five named ways out. Each row is two grid squares tall, so its Edge can run straight.
- **`expr` keeps its name in Flow files and reads as "boolean" on the canvas.** Renaming the value would need a new Flow format for no change in what a Flow does. Adding `switch` and `cases` needs none.

An Edge's `when` stays for now, and still runs.

## Considered Options

- **A new Node type.** Rejected: it decides, as a decision does, and would need its own colour, icon and rules everywhere a decision has them. The palette lists it beside the decision, so it is as easy to find.
- **Take every case that holds.** Rejected: that is what several `when`s do today, and it is why each has to exclude the others.
- **Make Edges fall back to a sibling once one reaches its limit, with no switch.** Rejected: all of a port's Edges are taken together, so which is the fallback would have to be marked on the Edge, where it can't be seen.
