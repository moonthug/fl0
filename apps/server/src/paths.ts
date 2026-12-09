import { homedir } from "node:os"
import { resolve } from "node:path"

export const repoRoot = resolve(import.meta.dirname, "../../..")
export const libraryDir = resolve(repoRoot, "library")
export const flowsDir = resolve(repoRoot, "flows")
// Run worktrees live outside the checkout, so its own typecheck and tests never pick them up.
export const worktreesDir = process.env.FL0_WORKTREES ?? resolve(homedir(), ".fl0/worktrees")
export const dbPath = process.env.FL0_DB ?? resolve(repoRoot, ".fl0/fl0.db")
