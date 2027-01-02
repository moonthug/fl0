import { existsSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { execa } from "execa"

const git = async (cwd: string, args: string[]) => {
  const result = await execa("git", args, { cwd, reject: false }).catch(() => undefined)

  return result?.exitCode === 0 ? result.stdout.trim() : undefined
}

// What an agent in a Run's worktree is told whatever its Node's prompt says: the Flow owns the branch, and what git has waiting on it. Empty outside a git checkout.
export async function workspaceNote(cwd: string): Promise<string> {
  if ((await git(cwd, ["rev-parse", "--show-toplevel"])) === undefined) return ""

  // A Flow that rebases on purpose has its own agent finish the rebase.
  const rebasing = (await Promise.all(["rebase-merge", "rebase-apply"].map(async dir => inGitDir(cwd, dir)))).some(Boolean)
  const lines = [
    "About your working directory: it is a git worktree whose branch the Flow commits and pushes, and its commits may already be on a pull request.",
    rebasing
      ? "- A rebase is in progress, started by the Flow: finish it as your task says, and rewrite nothing else."
      : "- Never rebase, squash, amend or reset its commits: a rewritten branch can't be pushed. Bring the base branch in only with `git merge`.",
    "- Keep screenshots and other scratch files under `.fl0/`, and never commit them or `git add -f` them: images reach the pull request through the Flow, not the repo.",
  ]
  const merging = await git(cwd, ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"])
  if (merging) {
    const name = (await git(cwd, ["for-each-ref", "--points-at", merging, "--format=%(refname:short)", "refs/remotes"]))?.split("\n")[0] || merging.slice(0, 7)
    const files = (await git(cwd, ["diff", "--name-only", "--diff-filter=U"]))?.split("\n").filter(Boolean) ?? []
    lines.push(
      `- A merge of ${name} is in progress, started by the Flow to bring the branch up to date.${files.length ? " It conflicts in:" : " Nothing in it conflicts any more."}`,
      ...files.map(file => `  - ${file}`),
      "  If you may edit files, resolve each conflict and `git add` it; the Flow's next commit concludes the merge. Never `git merge --abort` it. Where your task says to commit or abort the merge yourself, do as it says.",
    )
  } else {
    // Without a merge, unmerged paths come from the Flow putting the Run's kept changes back over a newer base.
    const files = (await git(cwd, ["diff", "--name-only", "--diff-filter=U"]))?.split("\n").filter(Boolean) ?? []
    if (files.length) lines.push(
      "- The Flow brought the branch up to date by putting the Run's kept changes back over the new base, and they conflict in:",
      ...files.map(file => `  - ${file}`),
      "  If you may edit files, resolve each conflict, remove its markers and `git add` it before anything is committed.",
    )
  }

  return lines.join("\n")
}

// git answers --git-path relative to the folder it ran in.
async function inGitDir(cwd: string, name: string): Promise<boolean> {
  const path = await git(cwd, ["rev-parse", "--git-path", name])

  return !!path && existsSync(isAbsolute(path) ? path : join(cwd, path))
}

// Told to every agent that can run commands, in any folder: it shares the machine, and its user, with the fl0 running it.
export const PROCESS_RULE = [
  "About processes: you share this machine with the fl0 running you, and can kill it.",
  "- Stop only processes you started, by the process id you got when you started them (`cmd & echo $!`, then `kill <pid>`).",
  "- Never stop processes by name, pattern or port: no `pkill`, no `killall`, no `fuser -k`, no `kill` fed by `pgrep`, `ps` or `lsof`.",
  "- Never run `fl0 down` or `fl0 stop` outside your own working directory.",
].join("\n")

// A Node's prompt with the engine's standing rules after it. The worktree note goes only in a folder the Run owns, as a person's own folder is theirs to rebase.
// runsCommands: whether the agent can run a command whatever its tools say, as a Codex agent always can.
export async function withWorkspaceNote(req: { prompt: string; cwd: string; shared?: boolean; tools?: string[]; runsCommands?: boolean }): Promise<string> {
  const note = req.shared ? "" : await workspaceNote(req.cwd)
  const rules = [note, req.runsCommands || req.tools?.includes("Bash") ? PROCESS_RULE : ""].filter(Boolean)

  return [req.prompt, ...rules].join("\n\n")
}
