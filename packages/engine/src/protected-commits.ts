import { execFileSync } from "node:child_process"
import type { NodeResult } from "./executor.ts"

// Putting protected files back can't undo a commit, so an agent Node's commits are checked as well, from where HEAD stood when it started.
export class ProtectedCommits {
  private constructor(private readonly workspace: string, private readonly globs: string[], private readonly start: string | undefined, private readonly base: string | undefined) {}

  // `base` is what the base branch pointed at, so a protected file main itself changed, merged in, doesn't count.
  static take(workspace: string, globs: string[], base?: string): ProtectedCommits {
    return new ProtectedCommits(workspace, globs, globs.length ? head(workspace) : undefined, base)
  }

  // Protected paths the Node's commits changed that still differ from the base, sorted.
  committed(): string[] {
    if (!this.start) return []
    const now = head(this.workspace)
    if (!now || now === this.start) return []

    const guarded = this.globs.map(glob => `:(glob)${glob}`)
    const changed = (from: string) => git(this.workspace, ["diff", "--no-renames", "--name-only", "-z", from, now, "--", ...guarded]).split("\0").filter(Boolean)
    // A base this checkout doesn't have, as one recorded before a fetch, can't be compared with, so the Node's start stands in.
    const base = this.base && known(this.workspace, this.base) ? this.base : this.start
    const fromBase = new Set(changed(base))

    return changed(this.start).filter(path => fromBase.has(path)).sort()
  }

  // A Node that committed a protected path fails naming it, so it never reaches the Node that pushes.
  check(result: NodeResult): NodeResult {
    if (result.kind !== "finished") return result
    const committed = this.committed()
    if (!committed.length) return result
    const { output: _, kind: __, ...kept } = result

    return { ...kept, kind: "failed", reason: `the agent committed protected files, which the Run must not push: ${committed.join(", ")}`, cause: "agent:protected" }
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
