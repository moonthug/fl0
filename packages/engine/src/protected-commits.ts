import { execFileSync } from "node:child_process"
import type { NodeResult } from "./executor.ts"

// Putting protected files back can't undo a commit, so after each Node the branch's commits are checked against the base as well.
export class ProtectedCommits {
  private constructor(private readonly workspace: string, private readonly globs: string[], private readonly start: string | undefined, private readonly base: string | undefined, private readonly kind: string) {}

  // `base` is what the base branch pointed at once merged in at open, so a protected file main itself changed doesn't count.
  static take(workspace: string, globs: string[], base: string | undefined, kind: string): ProtectedCommits {
    return new ProtectedCommits(workspace, globs, globs.length ? head(workspace) : undefined, base, kind)
  }

  // Protected paths the branch's commits changed from the base, sorted: judged from the base, not the Node's start, so an earlier attempt's commit is caught too.
  committed(): string[] {
    if (!this.start) return []
    const now = head(this.workspace)
    if (!now) return []

    const guarded = this.globs.map(glob => `:(glob)${glob}`)
    // A base this checkout doesn't have, as one recorded before a fetch, can't be compared with, so the Node's start stands in.
    const base = this.base && known(this.workspace, this.base) ? this.base : this.start
    // From where branch and base meet, so main's changes the branch hasn't merged in aren't counted as the branch's.
    return git(this.workspace, ["diff", "--no-renames", "--name-only", "-z", `${base}...${now}`, "--", ...guarded]).split("\0").filter(Boolean).sort()
  }

  // A Node after which the branch carries a protected path fails naming it, so it never reaches the Node that pushes.
  check(result: NodeResult): NodeResult {
    if (result.kind !== "finished") return result
    const committed = this.committed()
    if (!committed.length) return result
    const { output: _, kind: __, ...kept } = result

    return { ...kept, kind: "failed", reason: `the branch has commits that change protected files, which the Run must not push: ${committed.join(", ")}`, cause: `${this.kind}:protected` }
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
