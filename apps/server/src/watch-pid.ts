import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { WATCH_PID_FILE } from "@fl0/engine"

// Records this watcher's pid in the folder's .fl0, so an agent in a Run is refused a signal to it (FL0-158); returns what takes it away.
export function recordWatcher(folder: string): () => void {
  const file = join(folder, ".fl0", WATCH_PID_FILE)
  mkdirSync(join(folder, ".fl0"), { recursive: true })
  writeFileSync(file, `${process.pid}\n`)

  return () => rmSync(file, { force: true })
}
