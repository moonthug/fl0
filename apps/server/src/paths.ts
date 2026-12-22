import { execFileSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, resolve } from "node:path"

export const repoRoot = resolve(import.meta.dirname, "../../..")
export const libraryDir = resolve(repoRoot, "library")
// fl0's own folder: releases, the pinned link and the launcher, and nothing a Run writes (ADR 0015).
export const fl0Home = process.env.FL0_HOME ?? resolve(homedir(), ".fl0")
export const releasesDir = resolve(fl0Home, "releases")
// The folder this fl0 is local to, and the repo its Flows work on; fl0.yaml or the launcher sets it.
export const workRepo = process.env.FL0_REPO ?? repoRoot
// All the folder's own, so two folders' fl0s never share a file; this checkout keeps its Flows in flows/.
export const flowsDir = process.env.FL0_FLOWS ?? (workRepo === repoRoot ? resolve(repoRoot, "flows") : resolve(workRepo, ".fl0/flows"))
export const worktreesDir = process.env.FL0_WORKTREES ?? resolve(workRepo, ".fl0/worktrees")
export const dbPath = process.env.FL0_DB ?? resolve(workRepo, ".fl0/fl0.sqlite")
// Every opener claims the database for this folder, and is refused one another folder owns.
export const dbOptions = { folder: workRepo }

const real = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

// The release tag this code runs from, or undefined in a development checkout.
export const release = dirname(real(repoRoot)) === real(releasesDir) ? repoRoot.split("/").pop() : undefined

// True when flows would work on the repo this code runs from; a release is a download with no repo at all.
export function runsOwnRepo(): boolean {
  const common = (path: string) => {
    try {
      // stderr is dropped: outside a repo git prints "fatal: not a git repository", and that answer is expected here.
      return real(resolve(path, execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: path, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()))
    } catch {
      return undefined
    }
  }

  return common(workRepo) !== undefined && common(workRepo) === common(repoRoot)
}
