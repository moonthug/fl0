import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// Flows are worth committing; the rest of .fl0, its .env with secrets above all, belongs to this machine.
export const GITIGNORE = "*\n!.gitignore\n!flows/\n!flows/**\n"

// Writes .fl0/.gitignore when there is none, and leaves one that is there alone.
export function ignoreLocalFiles(folder: string): void {
  const home = join(folder, ".fl0")
  mkdirSync(home, { recursive: true })
  if (!existsSync(join(home, ".gitignore"))) writeFileSync(join(home, ".gitignore"), GITIGNORE)
}
