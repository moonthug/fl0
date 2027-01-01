# A ticket stacks on its blocker's open pull request

Status: Proposed

With FL0-232, the queue holds a ticket until every ticket that `blocks` it is Done. A chain of steps is then built one merge at a time, and each step waits for a person to review the one before. Most of that wait is the review. Building step 2 on step 1's branch while step 1 is in review lets the two move together, and step 2 sees step 1's code instead of guessing at it. The full write-up, with each option weighed, is [`docs/research/stacked-prs.md`](../research/stacked-prs.md).

Two choices are hard to reverse once Runs depend on them: when a blocker is far enough along to stack on, and what a stacked Run is built on.

## Decision

- **The trigger is a blocker In Review with an open, ready pull request.** Its ticket is in a review state and it has one open, non-draft PR from a branch fl0 made. A draft PR or a ticket still in progress holds the ticket as before. Waiting for approval was rejected: fl0-pr-merge merges an approved PR within minutes, so it would save almost nothing.
- **Only one blocker may be open.** A ticket whose other blockers are all Done stacks on the one that isn't. With two open blockers there would be two bases; it waits.
- **The base is the blocker's PR head when the Run starts.** The Run's worktree starts from `origin/<blocker's branch>` at that SHA, and its PR targets the blocker's branch, so GitHub and the reviews diff it against step 1, not `main`. The Run records the base ticket, PR, branch and SHA.
- **The base only comes in by merge ([ADR 0021](0021-a-run-only-adds-to-its-branch.md)).** When the blocker gets more commits, the stacked ticket's next Run merges its new head in, as the worktree already does for `main`. When the blocker merges, fl0-pr-merge retargets the stacked PR to `main` and merges `main` into it; a conflict sends the ticket back with a finding. Nothing rebases or force-pushes, so ADR 0021 stands unchanged.
- **One level deep, one Run at a time.** A ticket can't stack on a PR that is itself stacked, and the queue still starts one Run at a time.

## Consequences

- A stacked PR carries its base's commits until the base merges. Its diff on GitHub is right throughout, as it is against the base branch; pr-review must diff against the PR's base too, not `origin/main`.
- A stacked PR can't be merged first: fl0-pr-merge refuses a PR whose base isn't `main`, and a closed or sent-back base puts the stacked PR back to draft.
- Merging `main` straight into a branch after its base was squash-merged conflicts in any file both changed, as git can't tell the squash repeats commits the branch has. So the `pr-restack` Subflow merges the base's last commit, then `main` from just before the squash, then records the squash as merged, then merges the rest of `main`. What still conflicts is a real conflict, and goes back to the ticket.
- `pr-restack` pushes only to a pull request whose ticket is In Review. Any other ticket may have a Run on its branch, which a push would get in the way of; its next Run merges `main` in itself.
- Deeper stacks and stacking on several blockers are left for later; the depth is a setting so that can change without another decision on trigger or base.
