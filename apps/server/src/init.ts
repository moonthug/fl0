import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { CONFIG_FILE, DEFAULT_DB, Fl0Config } from "./config/config.ts"
import { ignoreLocalFiles } from "./config/gitignore.ts"
import { moveDb, type Moved } from "./move-db.ts"

export const FL0_YAML = `# How this folder's fl0 runs. Hosts, ids and secrets live in .fl0/.env, which git ignores.

# This folder's own database; no other fl0 opens it.
db: ${DEFAULT_DB}
`

export type InitResult = { created: string[]; offer?: string; moved?: Moved }

// Sets a folder up as its own fl0, and offers the Runs of an old database, the shared ~/.fl0/fl0.db first.
export function initFolder(dir: string, { home, move = false }: { home: string; move?: boolean }): InitResult {
  const created: string[] = []
  if (!existsSync(join(dir, CONFIG_FILE))) {
    writeFileSync(join(dir, CONFIG_FILE), FL0_YAML)
    created.push(CONFIG_FILE)
  }
  if (!existsSync(join(dir, ".fl0/.gitignore"))) {
    ignoreLocalFiles(dir)
    created.push(".fl0/.gitignore")
  }

  const to = databaseOf(dir)
  const offer = existsSync(to) ? undefined : [join(home, "fl0.db"), join(dir, ".fl0/fl0.db")].find(file => existsSync(file))
  if (offer && move) return { created, moved: moveDb({ from: offer, to, folder: dir }) }

  return { created, ...(offer && { offer }) }
}

// The database this folder's fl0.yaml names, whatever the caller's environment says.
export function databaseOf(dir: string): string {
  return Fl0Config.load({ cwd: dir, env: {} }).settings.find(s => s.name === "FL0_DB")?.value ?? join(dir, DEFAULT_DB)
}
