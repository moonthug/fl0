import { execa } from "execa"

const git = async (cwd: string, args: string[]) => {
  const result = await execa("git", args, { cwd, reject: false }).catch(() => undefined)

  return result?.exitCode === 0 ? result.stdout.trim() : undefined
}

// What an agent in a Run's worktree is told whatever its Node's prompt says: the Flow owns the branch, and what git has waiting on it. Empty outside a git checkout.
export async function workspaceNote(cwd: string): Promise<string> {
  if ((await git(cwd, ["rev-parse", "--show-toplevel"])) === undefined) return ""

  const lines = [
    "About your working directory: it is a git worktree whose branch the Flow commits and pushes, and its commits may already be on a pull request.",
    "- Never rebase, squash, amend or reset its commits: a rewritten branch can't be pushed. Bring the base branch in only with `git merge`.",
    "- Keep screenshots and other scratch files under `.fl0/`, and never commit them or `git add -f` them: images reach the pull request through the Flow, not the repo.",
  ]
  const merging = await git(cwd, ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"])
  if (merging) {
    const name = (await git(cwd, ["for-each-ref", "--points-at", merging, "--format=%(refname:short)", "refs/remotes"]))?.split("\n")[0] || merging.slice(0, 7)
    const files = (await git(cwd, ["diff", "--name-only", "--diff-filter=U"]))?.split("\n").filter(Boolean) ?? []
    lines.push(
      `- A merge of ${name} is in progress, started by the Flow to bring the branch up to date.${files.length ? " It conflicts in:" : " Nothing in it conflicts any more."}`,
      ...files.map(file => `  - ${file}`),
      "  If you may edit files, resolve each conflict and `git add` it; the Flow's next commit concludes the merge. Never `git merge --abort` it.",
    )
  }

  return lines.join("\n")
}
