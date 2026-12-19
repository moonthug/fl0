import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { openDb, openSqlite, schema, setDbOwner, type Sqlite } from "@fl0/db"

// The move won't go ahead, and nothing was changed.
export class MoveRefused extends Error {}

export type MoveOptions = { from: string; to: string; folder: string; force?: boolean; now?: () => Date }
export type Moved = { runs: number; to: string; stale?: string }

// Copies an old database, the shared ~/.fl0/fl0.db above all, into a folder's own (ADR 0015); the source is left as it was.
export function moveDb({ from, to, folder, force = false, now = () => new Date() }: MoveOptions): Moved {
  if (!existsSync(from)) throw new MoveRefused(`there is no database at ${from} to move`)
  if (existsSync(to) && real(from) === real(to)) throw new MoveRefused(`${from} is already this folder's database`)

  const pids = holders(from)
  if (pids.length) throw new MoveRefused(`${from} is still open in process ${pids.join(", ")}; stop the fl0 watch or server using it, an old release's too, and try again`)

  const source = openSqlite(from, { readonly: true, fileMustExist: true })
  try {
    const leases = liveLeases(source, now().getTime())
    if (leases.length) throw new MoveRefused(`${from} is still in use: ${[...new Set(leases)].join(", ")} looks after a waiting Run in it; stop it and try again`)

    const stale = clear(to, force, now())
    mkdirSync(dirname(to), { recursive: true })
    source.prepare("VACUUM INTO ?").run(to)

    const db = openDb(to)
    try {
      setDbOwner(db, folder)

      return { runs: db.select().from(schema.runs).all().length, to, ...(stale && { stale }) }
    } finally {
      db.$client.close()
    }
  } finally {
    source.close()
  }
}

// Makes room at the destination: an empty database goes, one with Runs is kept aside, and only when forced.
function clear(to: string, force: boolean, at: Date): string | undefined {
  if (!existsSync(to)) return undefined

  // Closing the last connection folds the WAL into the file, so renaming the file keeps everything.
  const existing = openSqlite(to)
  const runs = (existing.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'runs'").get() as { n: number }).n
    ? (existing.prepare("SELECT count(*) AS n FROM runs").get() as { n: number }).n
    : 0
  existing.close()

  if (runs && !force) throw new MoveRefused(`${to} already has ${runs} Run${runs === 1 ? "" : "s"}; to keep it aside as a .stale file and move over it, use --force`)
  if (!runs) {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${to}${suffix}`, { force: true })

    return undefined
  }

  const stale = `${to}.stale-${at.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "")}`
  renameSync(to, stale)

  return stale
}

function liveLeases(db: Sqlite, now: number): string[] {
  try {
    return (db.prepare("SELECT owner FROM run_leases WHERE expires_at >= ?").all(now) as { owner: string }[]).map(row => row.owner)
  } catch {
    // A database from before leases has none.
    return []
  }
}

// Other processes with the database or its WAL open, as lsof sees them on macOS and Linux.
function holders(path: string): number[] {
  const files = [path, `${path}-wal`, `${path}-shm`].filter(file => existsSync(file))
  const out = spawnSync("lsof", ["-t", ...files], { encoding: "utf8" }).stdout ?? ""

  return [...new Set(out.split("\n").filter(Boolean).map(Number))].filter(pid => pid !== process.pid)
}

function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}
