# Self Improvement changes a Flow only through a pull request

Until now no Run changed a Flow's file: the Dogfood flow protects `flows/**`, so a fix to a Flow's graph, prompt or limit waited for a person. Self Improvement now makes such a fix itself, once a person has approved it. Its `self-improvement-fix` Flow edits one Flow's JSON in a worktree of its own and bumps its version. A gate checks that the change is that file and nothing else, then runs `fl0 validate` and the tests that read the file, and the Flow opens a pull request as the App, labelled `self-improvement`. A person merges it, as every change reaches `main` ([ADR 0004](0004-fl0-acts-on-github-as-its-app.md)).

Three limits keep that safe:

- **Never its own files.** `flows/self-improvement*.json` stays protected, as the guard policy is in [ADR 0001](0001-dogfood-fl0.md). Otherwise a Flow that changes Flows could change what it may change. The gate refuses them too, in case an edit gets past the guard.
- **One change a Flow a week.** No pull request is opened while one for that Flow is open, or while its newest version is under 7 days old. A Run opens one at most per Flow, for its costliest approved fix. A version then holds one change, so step 3 can measure it against its baseline when it settles.
- **The version names its experiment.** The fix's ticket gets a `Version: <flowId>@<n>` line, which is how the measuring Flow finds it.

## Considered Options

- **Keep Flow fixes for a person.** Rejected: an approved, measurable change to a JSON file can wait weeks in the backlog for a few minutes of work.
- **Let the Dogfood flow make them from a ticket.** Rejected: it would have to stop protecting `flows/**`, for every ticket rather than only an approved fix, and pay for its whole build-and-review loop for a one-file change.

## Consequences

- A Flow's version can move without a person editing it, but never without a person merging it.
- The `self-improvement` label must exist in the repo, or opening the pull request fails.
- Should the checks fail twice, the fix's child Run fails, and with it that week's Self Improvement Run, after its tickets are made. The Run tries no later Flow fix; a person makes those fixes by hand from their tickets.
