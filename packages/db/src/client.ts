import { existsSync, mkdirSync, realpathSync } from "node:fs"
import { dirname, resolve } from "node:path"
import Database from "better-sqlite3"
import { and, eq, isNull, or, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { runSubject } from "./run-subject.ts"
import * as schema from "./schema.ts"

const migrationsFolder = resolve(import.meta.dirname, "../migrations")

// Refused: the database belongs to another folder's fl0.
export class DbOwnedElsewhere extends Error {
  constructor(readonly path: string, readonly owner: string, readonly folder: string) {
    super(`${path} belongs to the fl0 in ${owner}; this one is ${folder}. If this folder is a copy of that one, claim it with: fl0 move-db --from ${path}`)
  }
}

export type OpenOptions = { folder?: string }

// With a folder, the database is claimed for it, or refused when another folder's fl0 already owns it.
export function openDb(path: string, { folder }: OpenOptions = {}) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true })

  const sqlite = new Database(path)
  sqlite.pragma("journal_mode = WAL")

  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder })
  fillRunSubjects(db)
  if (folder && path !== ":memory:") claim(db, path, real(folder))

  return db
}

export type Db = ReturnType<typeof openDb>

// Sets the subject the runs_summary migration left out, as runSubject is TypeScript; after that, only Runs whose trigger names nothing are looked at again.
export function fillRunSubjects(db: Pick<Db, "select" | "update" | "transaction">) {
  const { runs, events } = schema
  const trigger = (path: string) => sql`json_extract(${events.payload}, ${`$.trigger.${path}`}) is not null`
  const rows = db.select({ id: runs.id, payload: events.payload }).from(runs).innerJoin(events, eq(events.seq, runs.startedSeq))
    .where(and(isNull(runs.subject), or(trigger("issue"), trigger("number"), trigger("cron")))).all()
  db.transaction(tx => {
    for (const { id, payload } of rows) {
      const subject = runSubject((payload as { trigger?: unknown }).trigger)
      if (subject) tx.update(runs).set({ subject }).where(eq(runs.id, id)).run()
    }
  })
}

// The folder that owns the database at path, if one has claimed it.
export function dbOwner(path: string): string | undefined {
  const db = openDb(path)
  try {
    return db.select().from(schema.instance).where(eq(schema.instance.id, 1)).get()?.folder
  } finally {
    db.$client.close()
  }
}

// Sets this folder as the owner of the database, whoever owned it before; for a database copied into a folder.
export function setDbOwner(db: Db, folder: string) {
  const row = { id: 1, folder: real(folder), createdAt: new Date().toISOString() }
  db.insert(schema.instance).values(row).onConflictDoUpdate({ target: schema.instance.id, set: { folder: row.folder } }).run()
}

function claim(db: Db, path: string, folder: string) {
  db.insert(schema.instance).values({ id: 1, folder, createdAt: new Date().toISOString() }).onConflictDoNothing().run()
  const owner = db.select().from(schema.instance).where(eq(schema.instance.id, 1)).get()!.folder
  // A renamed or moved folder leaves its old path behind as owner, and no fl0 can be running there.
  if (owner !== folder && !existsSync(owner)) return setDbOwner(db, folder)
  if (owner !== folder) {
    db.$client.close()
    throw new DbOwnedElsewhere(path, owner, folder)
  }
}

function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

// The bare SQLite connection, unmigrated: for reading or copying a database fl0 must not change, such as one being moved.
export function openSqlite(path: string, options: Database.Options = {}) {
  return new Database(path, options)
}

export type Sqlite = ReturnType<typeof openSqlite>
