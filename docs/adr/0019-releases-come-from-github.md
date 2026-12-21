# Releases are made on GitHub, and a machine only downloads them

A release used to be made on one laptop: `fl0 release vX` tagged the local checkout, never pushed the tag, and ran install, typecheck and test in a fresh clone before pinning it. A restart took minutes, nothing checked a PR before it merged, and two PRs that each passed on their own branch broke main together without anyone seeing it until a release refused to install. From now on, GitHub checks every PR and makes every release, and a machine installs what GitHub made.

## Decision

- **Every PR to `main`, and every push to it, runs the `ci` check** (`.github/workflows/ci.yml`): install, typecheck, test and `fl0 validate`. Branch protection on `main` requires it, so neither a person nor fl0-pr-merge can merge a red PR.
- **Every commit on `main` that passed `ci` becomes a release** (`.github/workflows/release.yml`). It gets the next `v0.N` tag, annotated `fl0 vN` as before, and a GitHub Release whose notes list the PRs merged since the last tag. The build CI made is attached as `fl0-vN.tar.gz`: the tree at the commit, the built canvas, and a `release.json` naming the commit.
- **CI acts on GitHub as `github-actions[bot]`**, with the workflow's own `GITHUB_TOKEN`. This is the one exception to [ADR 0004](0004-fl0-acts-on-github-as-its-app.md): fl0 itself still acts only as `fl0-app[bot]`. A release is GitHub's own work on a merged commit, not fl0 acting on a repo, and the token can't outlive the job or reach beyond this repo. The release job gives it to only the step that tags and publishes, after pnpm has run.
- **`fl0 release [tag]` downloads a release; it never makes one.** With no tag it takes the newest. It refuses a release whose commit has no passing `ci` check, and one whose `release.json` names another commit. Then it runs only `pnpm install --frozen-lockfile`, because native modules such as better-sqlite3 are built for each machine, and pins the release. It runs no typecheck, test or build: CI did. It reads the repo's Releases and checks without a login, which a public repo allows; reading isn't acting, so ADR 0004 doesn't apply.
- **A release that is already installed is only re-pinned**, with no network, so rolling back to an earlier release always works. This includes the v0.1 to v0.39 releases built locally before this decision.
- **A release serves the canvas CI built** (`vite preview`, with the same proxy to the server). A development checkout keeps serving its source live.

## Consequences

- A merge reaches a machine only through `ci`, and a restart costs a download and an install, not a full check.
- Release numbers belong to GitHub. Local tags v0.1 to v0.39 must be pushed once, before the first release, so the numbering carries on from v0.40; the release job refuses to guess when GitHub has no `v0.N` tag.
- The old local-build path is gone: it made tags that GitHub's numbering would collide with, and it skipped the check this decision makes the gate.
- A file under `.github/workflows/` can be pushed by fl0's App only with its **Workflows** permission. Without it, a Flow can't change CI.
- `fl0 release` still installs every dependency, devDependencies included: the server runs through tsx and the canvas through vite, so a `--prod` install would leave fl0 unable to start.

## Considered Options

- **Keep building on each machine, and only add the PR check.** Rejected: a restart stays slow, and the machine repeats a check CI has just passed.
- **Ship `node_modules` in the release.** Rejected: better-sqlite3 is native, so the archive would only work on the OS and CPU it was built on.
- **Have fl0's App make the releases.** Rejected: the App's key lives on a person's machine, and a release made by a workflow needs no key at all.
