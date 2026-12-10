# fl0 acts on GitHub only as its GitHub App

fl0 used to act on GitHub through a person's `gh` login. Its commits, pushes, PRs and comments then looked like that person's own: nobody could tell fl0's work from theirs in the history, and they were asked to review "their own" PRs. From now on, everything fl0 does on GitHub goes through fl0's GitHub App and shows as `fl0-app[bot]`.

## Decision

- **Flow runs** reach GitHub only through the github Adapter, acting as the App (`FL0_GITHUB_APP_ID`, `FL0_GITHUB_APP_KEY`):
  - every `gh` call uses the App's token;
  - a commit takes the App's identity from the `identity` op;
  - a push goes through the `push` op, with the App's token.
- **Work done for fl0 outside a run** is fl0's too, whether a lead session or an agent does it by hand. It commits as `fl0-app[bot] <367311360+fl0-app[bot]@users.noreply.github.com>`, and it pushes and opens PRs with an App installation token.
- **Tokens stay out of sight.** An installation token is minted for its repo when it's needed, expires within the hour, and reaches `gh` or `git` only through its environment. It is never printed, logged or written to a file.
- **People decide, the App acts.** A person's approving review is the decision to merge, and fl0 then makes the merge as the App. fl0 never merges a PR that no person has approved. Reviews and approvals stay under people's own accounts.

## Consequences

- The github Adapter still falls back to a person's login (`FL0_GITHUB_ACCOUNT`) when the App settings are missing. Under this decision, that fallback should go: without the App, a run's GitHub steps fail rather than act as a person.
- GitHub shows the owner's avatar on the App's bot user until the App has a logo of its own.

## Considered Options

- **A person's account, with fl0's work marked in commit messages.** Rejected: history, blame and review still name the person, and fl0 holds their long-lived token.
- **A separate machine-user account.** Rejected: it needs its own login and a long-lived token. An App's tokens are short-lived and limited to the repos it is installed on.
