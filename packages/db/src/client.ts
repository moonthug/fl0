import { mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import * as schema from "./schema.ts"

const migrationsFolder = resolve(import.meta.dirname, "../migrations")

export function openDb(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true })

  const sqlite = new Database(path)
  sqlite.pragma("journal_mode = WAL")

  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder })

  return db
}

export type Db = ReturnType<typeof openDb>

// A consistent copy of a database another process may still be writing: SQLite reads its write-ahead log too. `to` must not exist.
export function copyDatabase(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true })
  const sqlite = new Database(from, { fileMustExist: true })
  try {
    sqlite.prepare("VACUUM INTO ?").run(to)
  } finally {
    sqlite.close()
  }
}
