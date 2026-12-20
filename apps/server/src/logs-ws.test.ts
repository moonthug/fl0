import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { serve, type ServerType } from "@hono/node-server"
import { FlowVersions, SqliteEventLog, WatcherLines, openDb, type Db } from "@fl0/db"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createServer } from "./app.ts"
import { FlowFolder } from "./flows.ts"

type Entry = { kind: string; run?: { id: string }; line?: { ticket?: string } }

describe("/ws/logs", () => {
  let server: ServerType | undefined
  let db: Db
  let log: SqliteEventLog
  let port: number

  beforeEach(async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-logs-ws-"))
    db = openDb(join(dir, "fl0.db"))
    log = new SqliteEventLog(db)
    const { app, injectWebSocket } = createServer({
      flows: new FlowFolder(dir, () => [], {}), versions: new FlowVersions(db), skills: () => [],
      runs: { engine: {} as never, log, db }, followMs: 20,
    })
    port = await new Promise<number>(resolve => {
      server = serve({ fetch: app.fetch, port: 0 }, info => resolve(info.port))
      injectWebSocket(server)
    })
  })

  afterEach(() => new Promise<void>(done => (server ? server.close(() => done()) : done())))

  it("streams new Run events and watcher lines as they happen, as its filters allow", async () => {
    // A second store on the same file, as fl0 watch writes from its own process.
    const watcher = new WatcherLines(openDb(db.$client.name))
    const seen: Entry[] = []
    const ws = new WebSocket(`ws://localhost:${port}/ws/logs?flow=ticket-to-pr`)
    await new Promise(resolve => (ws.onopen = resolve))
    ws.onmessage = m => seen.push(...(JSON.parse(String(m.data)) as { entries: Entry[] }).entries)
    await new Promise(r => setTimeout(r, 40))

    log.append({ kind: "run.started", runId: "r1", flowId: "ticket-to-pr", flowVersion: 1, trigger: { issue: { key: "PROJ-12", title: "Retry" } } })
    log.append({ kind: "run.started", runId: "r2", flowId: "pick-next", flowVersion: 1, trigger: { cron: "*/15 * * * *" } })
    watcher.append({ at: Date.now(), level: "warn", kind: "queue-skip", flowId: "ticket-to-pr", ticket: "PROJ-44", reason: "blocked:PROJ-48", message: "queue skipped PROJ-44: blocked by PROJ-48 (open)" })
    watcher.append({ at: Date.now(), level: "info", kind: "watching", flowId: "pick-next", ticket: "PROJ-99", message: "watching pick-next" })
    for (let i = 0; i < 50 && seen.length < 2; i++) await new Promise(r => setTimeout(r, 20))
    await new Promise(r => setTimeout(r, 60))
    ws.close()

    expect(seen.map(e => e.run?.id ?? e.line?.ticket).sort()).toEqual(["PROJ-44", "r1"])
  })

  it("closes the socket, and keeps serving, when a look for new lines fails", async () => {
    const touched = log.touchedSince.bind(log)
    log.touchedSince = () => { throw new Error("database is locked") }
    const ws = new WebSocket(`ws://localhost:${port}/ws/logs`)
    const closed = new Promise<number>(resolve => (ws.onclose = e => resolve(e.code)))

    expect(await closed).toBe(1011)
    log.touchedSince = touched
    expect((await fetch(`http://localhost:${port}/api/health`)).ok).toBe(true)
  })
})
