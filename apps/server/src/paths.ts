import { execFileSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, resolve } from "node:path"

export const repoRoot = resolve(import.meta.dirname, "../../..")
export const libraryDir = resolve(repoRoot, "library")
// FL0_FLOWS points the server at another folder, so a trial save never touches the repo's own flows/.
export const flowsDir = process.env.FL0_FLOWS ?? resolve(repoRoot, "flows")
// fl0's own folder: releases, the pinned link, the launcher and run worktrees.
export const fl0Home = process.env.FL0_HOME ?? resolve(homedir(), ".fl0")
export const releasesDir = resolve(fl0Home, "releases")
// The repo flows work on; the launcher points a pinned release back at the fl0 checkout it was cut from.
export const workRepo = process.env.FL0_REPO ?? repoRoot
// Run worktrees live outside the checkout, so its own typecheck and tests never pick them up.
export const worktreesDir = process.env.FL0_WORKTREES ?? resolve(fl0Home, "worktrees")
export const dbPath = process.env.FL0_DB ?? resolve(repoRoot, ".fl0/fl0.db")

const real = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

// The release tag this code runs from, or undefined in a development checkout.
export const release = dirname(real(repoRoot)) === real(releasesDir) ? repoRoot.split("/").pop() : undefined

// True when flows would work on the repo this code runs from; a release is a clone with its own repo.
export function runsOwnRepo(): boolean {
  const common = (path: string) => {
    try {
      return real(resolve(path, execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: path, encoding: "utf8" }).trim()))
    } catch {
      return undefined
    }
  }

  return common(workRepo) !== undefined && common(workRepo) === common(repoRoot)
}
