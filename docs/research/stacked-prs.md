# Stacked pull requests: a ticket built on its blocker's open PR

FL0-233. With FL0-232, the queue holds a ticket until every ticket that `blocks` it is **Done**, so a chain of steps is built one merge at a time, with a person's review between each. Stacking lets step 2 start as soon as step 1's PR is in review. Step 2 is built on step 1's branch instead of `main`, so it sees step 1's code and can't clash with it.

```
main ──●─────────────────────────────●  (PROJ-15 merged)
        \                           /
         ●── fl0/proj-15 (PR #1 → main)
              \
               ●── fl0/proj-16 (PR #2 → fl0/proj-15)
                    └ on PR #1's merge: retarget to main, merge main in
```

The ticket's diagram said "rebase onto main". [ADR 0021](../adr/0021-a-run-only-adds-to-its-branch.md) says a Run's branch only moves forward, so this write-up keeps that rule and brings `main` in with a merge (question 3).

Designs: [`docs/designs/stacked-prs/`](../designs/stacked-prs/). Draft decision: [ADR 0029](../adr/0029-a-ticket-stacks-on-its-blockers-open-pull-request.md).

## Where things are today

- **The queue** (`packages/adapters/src/itsaplan/plan.ts`, `triggers.ts`): `readyWithSkips` skips a ticket with a blocker that isn't Done, and the skip becomes `{ kind: "blocked", by }` for the queue API (`QueueHold` in `apps/web/src/lib/api.ts`). `FlowQueue.tsx` shows it as 🔒 and "blocked by PROJ-15".
- **The worktree** (`packages/engine/src/workspaces/git-worktrees.ts`): a Run's branch starts from `origin/<baseBranch>`, the remote's default branch when left out. A branch with commits carries on and has its base merged in (ADR 0021).
- **The PR** (`flows/pr-publish.json`, `packages/adapters/src/github/ops.ts`): opened against the repo's default branch. The github ops already read a PR's `base`.
- **Merging** (`flows/fl0-pr-merge.json`): on approval it merges `main` into a conflicting branch (`conflicts`, `merge`, `resolve`), squash-merges (`merge-updated`), and sends a ticket back with a finding through `rework` and `to-todo`.
- **Reviews** (`flows/pr-review.json`): every prompt and the changed-files script diff against `git merge-base HEAD origin/main`.

## 1. When is a blocker far enough along to stack on?

| Option | For | Against |
| --- | --- | --- |
| **A. In Review with an open, ready (non-draft) PR** | Step 2 starts while step 1 waits for a person, which is the point: review is the slow part. | Step 1 may still change; step 2 merges those changes in later (question 2). |
| B. Approved | Step 1's code is settled. | fl0-pr-merge merges an approved PR within minutes, so B saves almost nothing over waiting for Done. |
| C. Any open PR, draft included | Earliest start. | A draft PR is still being built or reviewed by fl0; stacking on it builds on code no one has looked at. |

**Recommendation: A.** A blocker is *stackable* when its ticket is in a review state (In Review) and it has exactly one open, non-draft PR whose head branch fl0 made (`fl0/<key>`). Anything earlier stays 🔒.

A ticket stacks only when **exactly one** of its blockers is not Done and that one is stackable. With two open blockers there are two bases; fl0 doesn't merge them into one, it waits.

## 2. Which base is it built on, and what when the base moves?

The Run's worktree starts from the blocker's PR head: `origin/fl0/proj-15` at the SHA it has when the Run starts. The Run records that branch and SHA (`stack: { on: "PROJ-15", pr: 1, branch, sha }`) in its trigger data, so the Run header and Runs list can show it.

When the blocker gets more commits afterwards (a rework round on PR #1):

| Option | For | Against |
| --- | --- | --- |
| **A. Merge the base's new head in at the stacked ticket's next Run** | It's what the worktree already does for `main` (ADR 0021): a branch with commits has its base merged in. Nothing new to run between Runs. | PR #2 shows step 1's old code until its next Run. Its diff is still right, as GitHub diffs PR #2 against `fl0/proj-15`'s current head. |
| B. Merge it in as soon as the base is pushed | PR #2 is always current. | A new trigger and a push to PR #2 that no ticket asked for, for every rework of #1, each needing its checks run again. |
| C. Rebase onto the new head | Clean history. | Against ADR 0021: rewrites a pushed branch and needs a force-push. |

**Recommendation: A**, and at the base's merge (question 3). Merging is the only way the branch moves, so ADR 0021 holds without change. The PR stays diffed against the base branch, so a person's review of PR #2 never sees step 1's code, whichever SHA PR #2 was built on.

## 3. What happens when the base merges?

On PR #1's squash-merge, PR #2 must point at `main`, and its branch must take `main` in. The squash commit holds the same changes as `fl0/proj-15`, so the merge of `main` into `fl0/proj-16` is usually clean, and where step 1 changed in its last round the merge sorts it out.

Who does it:

| Option | For | Against |
| --- | --- | --- |
| **A. fl0-pr-merge, after its merge Node** | It knows the moment the merge happens, it already merges `main` into a branch, checks and pushes, and it already has the rework path for a conflict. | The Flow grows; it handles one more PR than the one it merged. |
| B. A new Flow on a "PR merged" trigger | Small and separate. | Duplicates fl0-pr-merge's merge, checks and rework Nodes, and needs a new trigger. |
| C. The watcher | No Flow needed. | Work the canvas can't show or retry, against fl0 doing its work in Flows. |

**Recommendation: A**, as Nodes after `merge-updated` in fl0-pr-merge:

1. **Find stacked PRs**: open PRs whose base is the merged branch (github `listPullRequests` with `base`).
2. **Retarget**: set each one's base to `main`. GitHub does this itself when the merged branch is deleted, so the Node only does it when the branch is kept.
3. **Bring `main` in**: merge `origin/main` into the stacked branch as the App, in a worktree, and push. A plain push, never `--force` (ADR 0021).
4. **On conflict**: push nothing, post a finding on PR #2 naming the conflicting files, move its ticket to Todo with that finding, as `rework`/`to-todo` already do. The ticket's next Run opens with the merge in progress for its agent to resolve (ADR 0021).

Rebasing onto `main` was rejected: it rewrites PR #2's commits, needs a force-push, and moves review comments off their commits, all of which ADR 0021 was written to stop.

## 4. What if the base is closed or sent back?

| Event | What happens to PR #2 and its ticket |
| --- | --- |
| PR #1 **closed without merging** | PR #2 goes back to **draft**, with a comment "its base PR #1 was closed". Its ticket moves to **Blocked** with the same comment. A person decides: retarget by hand, or close it. |
| PR #1 **sent back** (its ticket to Todo for rework, or the PR back to draft) | PR #2 goes back to **draft**; its ticket stays where it is. When PR #1 is back In Review, PR #2's ticket is stackable again, and its next Run merges PR #1's new head in (question 2). |
| PR #1's branch **deleted** while open | Treated as closed. |

A draft PR isn't merged by fl0-pr-merge, so PR #2 can't be merged before PR #1. To be sure, fl0-pr-merge also refuses a PR whose base isn't `main`, saying so on the PR.

Who does it: a new small Flow, `fl0-stack-guard`, on the github "pull request closed" and itsaplan "issue moved" triggers, filtered to PRs that others are stacked on. fl0-pr-merge only runs on approval, so it can't see a close or a send-back.

## 5. Limits: depth and concurrency

- **Depth 1 to start**: a ticket may stack on a PR that targets `main`, not on a PR that is itself stacked. That covers the two-step case the ticket draws. A deeper stack multiplies the cases in question 4 (a middle PR closed, a bottom PR's merge restacking two levels), and each level adds a merge that can conflict. The limit is one setting (`stack.depth`, default 1) so it can be raised once depth 1 has run for a while; the queue shows a ticket over the limit as 🔒 as today.
- **One Run at a time**: unchanged. Stacking changes which tickets are ready, not how many Runs go at once ([ADR 0013](../adr/0013-ready-nodes-run-side-by-side.md) is about Nodes in one Run). One Run at a time also means a stacked Run never races its base's rework Run for the same branch.
- **Queue order**: a stackable ticket is ready like any other and is taken by priority, then age. A blocked ticket's rework Run comes first when both are ready, since PR #2 builds on PR #1.

## 6. Reviews diff against the PR's base

`pr-review` diffs `git merge-base HEAD origin/main`. For PR #2 that includes step 1's whole change, so the reviewers would judge step 1 again and the score Node would overrate PR #2's size.

**Recommendation:** pr-review reads the PR's base ref (github `readPullRequest` already returns `base`), fetches it, and every prompt and the changed-files script use `git merge-base HEAD origin/{{nodes.pr.output.base}}`. For a PR on `main` this is the same as today. After the base merges and PR #2 is retargeted, the next review uses `main` again with no special case.

## Build tickets

Filed in Backlog, each blocked by the one before it, in build order:

| # | Ticket | What | Files |
| --- | --- | --- | --- |
| a | FL0-249 | The queue treats a blocker In Review with an open, ready PR as stackable, and the queue API and UI show `⤴ stacks on PROJ-15` instead of 🔒 ([02](../designs/stacked-prs/02-queue-stacks-on.png)). | `packages/adapters/src/itsaplan/{plan,triggers}.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/components/FlowQueue.tsx` |
| b | FL0-250 | Ticket to PR builds a stacked ticket from the blocker's head and opens its PR against the blocker's branch, recording the stack on the Run. **Changes `flows/`: a person's change, not a fl0-bot ticket.** | `flows/fl0-ticket-to-pr.json`, `flows/pr-publish.json`, `packages/engine/src/workspaces/git-worktrees.ts`, `packages/adapters/src/github/ops.ts` |
| c | FL0-251 | pr-review diffs against the PR's base. **Changes `flows/`: a person's change.** | `flows/pr-review.json` |
| d | FL0-252 | On the base's merge, fl0-pr-merge retargets stacked PRs to `main` and merges `main` in; a conflict goes back to the ticket with a finding. It refuses to merge a PR whose base isn't `main`. **Changes `flows/`: a person's change.** | `flows/fl0-pr-merge.json`, `packages/adapters/src/github/ops.ts` |
| e | FL0-253 | Base closed or sent back: the stacked PR goes back to draft, and on a close its ticket goes to Blocked. **Adds a Flow under `flows/`: a person's change.** | `flows/fl0-stack-guard.json` (new), `packages/adapters/src/github/{ops,triggers}.ts` |
| f | FL0-254 | The Run header shows `⤴ on PROJ-15 #1`, linking to the base Run and PR ([01](../designs/stacked-prs/01-stacked-run-header.png), [04](../designs/stacked-prs/04-base-merged.png), [05](../designs/stacked-prs/05-restack-conflict.png), [06](../designs/stacked-prs/06-base-closed.png)). | `apps/web/src/components/RunHeader.tsx`, `apps/server/src/` (Run's stack in its API) |
| g | FL0-255 | The Runs list badges a stacked Run and groups a stack's Runs under its base ([03](../designs/stacked-prs/03-runs-list-stack.png)). | `apps/web/src/components/RunList.tsx`, `apps/server/src/` (Runs API) |
