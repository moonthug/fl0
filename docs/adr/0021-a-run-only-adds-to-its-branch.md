# A Run only adds to its branch

A Run that reworks a pull request starts on a branch `main` has usually moved past. Two rework Runs brought theirs up to date by rewriting it, one with a squash and one with a rebase. The plain push that followed was rejected as non-fast-forward, after the build had been paid for. The rewritten commits carried the machine's git identity, against [ADR 0004](0004-fl0-acts-on-github-as-its-app.md), and the squash lost the commit message's body.

There were two ways to bring a branch up to date: merge the base into it, or rebase it and push with `--force-with-lease` against the pull request's head.

## Decision

- **A Run's branch only moves forward.** When a Run's worktree opens on a branch that has work, fl0 merges the base branch into it with a merge commit, as the App. It never rebases, squashes or amends, and nothing in a Run force-pushes to do so.
- **Why merge, not a leased force-push:**
  - The Flow's plain push stays a fast-forward, so it can't be rejected and no Flow needs `force`.
  - The pull request keeps its earlier commits, so review comments stay on the commits they were made on, and a review's "fixed in" reply names a commit that still exists.
  - No commit is re-authored or re-messaged, so none can pick up another identity or lose its body.
  - Pull requests are squash-merged, so the merge commits never reach `main`.
- **The same rule joins two copies of the branch.** Commits only this machine has and commits only GitHub has are merged, not replayed. If they conflict, the worktree doesn't open and a person sorts it out.
- **A merge of the base that conflicts is left in progress** for the Run's agent to resolve; the Flow's commit concludes it.
- **Agents are told, and the push op checks.** Every agent Node in a Run's worktree has the rule added to its prompt. The github `push` op refuses a branch whose head doesn't contain its head on GitHub, unless the Flow asked for `force`.
- **Merging an approved pull request follows the rule too.** `fl0-pr-merge` first rebased a conflicting pull request and pushed it with `force`. When `main` moved during the checks, the branch had been rewritten and still couldn't be merged. It now merges `main` in, checks, and pushes only once `main` has stood still, bringing the branch up to date again up to three times. If `main` keeps moving, it says so on the pull request and pushes nothing.
- **A Flow that rebases on purpose still can**, with `force` on its push; none of fl0's own does. While a rebase is in progress the agent is told to finish it instead.

## Consequences

- A long-lived pull request collects one merge commit per rework that found `main` moved. They are noise in the PR's commit list and vanish at the squash-merge.
- A repository that merges pull requests with merge commits or rebase-merge would carry these merge commits into its main line. Supporting that well means making the choice a Flow's, which is later work.
- Going back to rebase would bring back the force-push, and with it the need to make every rewritten commit the App's and keep its message. The identity env and the push op's identity check would still hold, but review comments would again detach.
