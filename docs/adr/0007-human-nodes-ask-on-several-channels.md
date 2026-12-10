# A human node asks on several channels at once, and the first answer wins

A person may be on the canvas, in Matrix or on the ticket when a run needs them, and fl0 can't know which. Before this, a node asked in one place only. `fl0-ticket-to-pr` worked around that by posting its question as a plain comment and a Matrix message, ending the run, and leaving `fl0-matrix-answers` to move the ticket back to Todo when someone replied, so a fresh run started from scratch.

## Decision

- **One node, several channels.** A human node lists `channels`, each a channel type an adapter provides (`matrix`, `itsaplan`) or the built-in `ui`, with its config (a room, a ticket key). It asks on all of them when it runs, and the run waits on the node. Asking fails only when every channel fails; a channel that can't ask is recorded on the run and left out.
- **The first answer wins.** Whichever channel hears an answer first finishes the node with `{ answer, channel, by }`, and the run goes on from there. A later answer, on any channel, finds the node no longer waiting and is refused.
- **The others are closed.** Once the node is answered or times out, every other channel it asked on gets a close note, such as "Answered on itsaplan by alex: …" or "No answer in time", so each place shows the question is settled. Closing is best effort and in the background: a channel that can't close is recorded on the run and holds nothing up.
- **The same run carries on.** An answer resumes the waiting run, with its workspace, its agents' sessions and its earlier output, rather than starting a new one. Which process listens for and applies the answer is [ADR 0006](0006-one-lease-per-waiting-run.md)'s lease.

## Considered Options

- **One channel per human node, in parallel branches joined with `any`.** Rejected: the branch that loses keeps waiting and never closes its question, and each Flow would repeat the same fan-out by hand.
- **Ask, end the run, and rerun on the answer** (`fl0-matrix-answers`). Rejected: the rerun starts from scratch, losing what triage and build already did, and needs a second Flow per place to listen in. It is retired.
