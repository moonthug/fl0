# Bash may read protected paths in a worktree

[ADR 0001](0001-dogfood-fl0.md) says a Run may not change its protected paths, such as `flows/**` and the guard's own code. The guard kept that promise for Bash in two ways:
- **Before a command:** it refused any command whose text named a protected path.
- **After it:** `afterBash` put back whatever the command had changed.

The first refused reads as well as writes: `cat flows/x.json`, `grep -r foo flows/` and `git diff -- flows/`. A builder or reviewer that had to check a Flow file spent its turns working round the guard, and on FL0-227 the review ran out of budget doing so.

## Decision

| Workspace | Bash command naming a protected path | After it runs |
| --- | --- | --- |
| worktree | allowed | `afterBash` puts back any protected file it changed, added or deleted, and tells the agent |
| shared | refused, as before | nothing is put back |

- **The guard's patterns still apply everywhere.** A command matching the Flow's `guard` patterns is refused, whatever paths it names.
- **Edit tools still refuse before they run.** `Write`, `Edit`, `MultiEdit` and `NotebookEdit` are refused on a protected path in either kind of workspace.
- **A shared workspace keeps the refusal.** It is a person's own checkout, and fl0 takes no copy of it to put back, so refusing beforehand is the only guard Bash has there.

Telling a read from a write by parsing the command was rejected. `cd`, variables and scripts hide what a command writes, which is why the promise already rested on checking afterwards.

## Consequences

- A command that writes a protected file runs, and the file is put back after it. The agent is told, and the agent executor's own restore fails the Node if anything is still changed when it ends.
- The ChatGPT provider has no hooks ([ADR 0016](0016-agent-nodes-name-their-provider.md)), so this change doesn't touch it. Its protected files are still put back when the Node ends.
