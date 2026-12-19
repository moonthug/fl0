import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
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

export type OldDatabase = { from?: string; reason?: string }

// Where a folder's Runs lived before ADR 0015: ~/.fl0/fl0.db for the one repo the old launcher sent there, else the folder's own .fl0/fl0.db.
export function oldDatabase(folder: string, home: string): OldDatabase {
  const shared = join(home, "fl0.db")
  const own = join(folder, ".fl0/fl0.db")
  const repo = launcherRepo(home)
  if (repo !== undefined && real(repo) === real(folder) && existsSync(shared)) return { from: shared }
  if (existsSync(own)) return { from: own }
  if (!existsSync(shared)) return { reason: `there is no old database for ${folder}: neither ${own} nor ${shared}` }
  if (repo === undefined) return { reason: `no launcher in ${home} says which folder ${shared} belonged to; if it was this one, pass --from ${shared}` }

  return { reason: `${shared} belonged to the fl0 in ${repo}, not this folder, and ${own} isn't there; name another database with --from` }
}

// The repo the launcher hands the shared database, or a release, to; old and new launchers both quote it after FL0_REPO=.
function launcherRepo(home: string): string | undefined {
  const launcher = join(home, "bin/fl0")
  if (!existsSync(launcher)) return undefined
  const quoted = /FL0_REPO=('(?:[^']|'\\'')*')/.exec(readFileSync(launcher, "utf8"))?.[1]

  return quoted?.slice(1, -1).replaceAll(`'\\''`, "'")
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
