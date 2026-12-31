import { execFileSync } from "node:child_process"
import type { NodeResult } from "./executor.ts"

// Putting protected files back can't undo a commit, so after each Node the branch's commits are checked against the base as well.
export type ProtectedCommitsOptions = { base?: string; baseRef?: string; branch?: string; kind: string }

export class ProtectedCommits {
  private constructor(private readonly workspace: string, private readonly globs: string[], private readonly start: string | undefined, private readonly options: ProtectedCommitsOptions) {}

  // `base` is what the base branch pointed at when the Run opened and `baseRef` names it now; `branch` finds what is already pushed.
  static take(workspace: string, globs: string[], options: ProtectedCommitsOptions): ProtectedCommits {
    return new ProtectedCommits(workspace, globs, globs.length ? head(workspace) : undefined, options)
  }

  // Protected paths the branch changed that it hasn't pushed, sorted, and the commit to put them back to: judged from the base, not the Node's start, so an earlier attempt's commit is caught too.
  committed(): { paths: string[]; from?: string } {
    if (!this.start) return { paths: [] }
    const now = head(this.workspace)
    if (!now) return { paths: [] }

    const guarded = this.globs.map(glob => `:(glob)${glob}`)
    const { base, baseRef, branch } = this.options
    // The base as it is now first, so main's protected changes the branch merged mid-Run are main's; one this checkout lacks falls back to the Node's start.
    const tip = [baseRef, base].find(rev => rev && known(this.workspace, rev)) ?? this.start
    const from = git(this.workspace, ["merge-base", tip, now]).trim() || tip
    const changed = (since: string, paths: string[]) => git(this.workspace, ["diff", "--no-renames", "--name-only", "-z", since, now, "--", ...paths]).split("\0").filter(Boolean)
    // From where branch and base meet, so main's changes the branch hasn't merged in aren't counted as the branch's.
    const paths = changed(from, guarded)
    // What is already on the remote branch wasn't pushed by this Run and isn't its to undo, as a person's own commit to the PR.
    const pushed = branch && paths.length ? git(this.workspace, ["for-each-ref", "--format=%(objectname)", `refs/remotes/*/${branch}`]).split("\n").filter(Boolean) : []
    // Only a path every remote's branch already has is exempt: one a fork has and the push's remote lacks would still be pushed.
    const differs = new Set(pushed.flatMap(ref => changed(ref, paths.map(p => `:(literal)${p}`))))
    const unpushed = pushed.length ? paths.filter(p => differs.has(p)) : paths

    return { paths: unpushed.sort(), from }
  }

  // A Node after which the branch carries a protected path fails naming it, so it never reaches the Node that pushes.
  check(result: NodeResult): NodeResult {
    if (result.kind !== "finished") return result
    const { paths, from } = this.committed()
    if (!paths.length) return result
    const { output: _, kind: __, ...kept } = result
    // The Run may not touch them, so a person puts them back in a new commit: the branch is never rewritten.
    const wayOut = from ? `; a person can put them back to the base's copy in a new commit: git checkout ${from.slice(0, 7)} -- ${paths.join(" ")} && git commit` : ""

    return { ...kept, kind: "failed", reason: `the branch has commits that change protected files, which the Run must not push: ${paths.join(", ")}${wayOut}`, cause: `${this.options.kind}:protected` }
  }
}

// HEAD's commit, or undefined in a folder that isn't a git checkout or has no commits yet.
function head(cwd: string): string | undefined {
  try {
    return git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]).trim() || undefined
  } catch {
    return undefined
  }
}

function known(cwd: string, commit: string): boolean {
  try {
    git(cwd, ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`])
    return true
  } catch {
    return false
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1024 * 1024 * 1024 })
}
