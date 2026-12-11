# Run commits are unsigned drafts; GitHub signs them through the App

fl0's commits are authored as `fl0-app[bot]` ([ADR 0004](0004-fl0-acts-on-github-as-its-app.md)), so a person's signing key can't make them Verified, and a signing prompt on the machine stalls a run. Flow nodes worked around one person's git config with `git -c commit.gpgsign=false`, which left orgs that require signed commits unable to use fl0.

## Decision

- **Local commits in a run are never signed.** The engine gives every script, gate and agent in a run `commit.gpgsign=false` and `tag.gpgsign=false` through `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`, after any pairs already set. They are drafts, whatever the mode.
- **The github adapter decides how they reach GitHub**, through its `signCommits` setting (`GithubOptions.signCommits` or `FL0_GITHUB_SIGN_COMMITS`, default `off`):
  - `off`: `push` runs `git push` as before, so the commits on GitHub are the unsigned local ones.
  - `github`: `push` rebuilds each new local commit through GitHub's git API (blobs, tree, commit) as the App, with no committer, so GitHub makes and signs it: Verified, committer `GitHub`. It then moves the branch ref and points the worktree and its remote-tracking refs at GitHub's commits. No key is needed on the machine.
- `push` reports the mode it used in its output, so a run's event log shows it.

## Consequences

- An org that requires signed commits sets `FL0_GITHUB_SIGN_COMMITS=github`.
- In `github` mode the commits on GitHub have new shas, and the run's branch is moved onto them. The API has no compare-and-swap for refs, so a forced update re-reads the branch just before it and fails if the branch moved since push first read it, as `--force-with-lease` does; only a move in the moment between that check and the update gets past it.
- A root commit can't be sent through the API; runs always build on a branch GitHub has.

## Considered Options

- **Sign locally with a key for the App.** Rejected: a key on every machine that runs fl0, and GitHub verifies only keys a user has uploaded, which a bot account can't do.
- **Keep `-c commit.gpgsign=false` in each node.** Rejected: every new node has to remember it, and it still leaves the commits unverified.
