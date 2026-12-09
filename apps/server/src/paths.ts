import { resolve } from "node:path"

export const repoRoot = resolve(import.meta.dirname, "../../..")
export const libraryDir = resolve(repoRoot, "library")
export const flowsDir = resolve(repoRoot, "flows")
export const dbPath = process.env.FL0_DB ?? resolve(repoRoot, ".fl0/fl0.db")
