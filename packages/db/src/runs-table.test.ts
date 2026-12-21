import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { RunEvent } from "@fl0/engine"
import { eq } from "drizzle-orm"
import { describe, expect, it } from "vitest"
import { openDb, type Db } from "./client.ts"
import { SqliteEventLog } from "./event-log.ts"
import { runsFromEvents, spendingFromEvents } from "./runs-from-events.ts"
import { rebuildRuns } from "./runs-table.ts"
import { runs, runsSeen, events } from "./schema.ts"

// What an fl0 from before ADR 0020 does on append: the event only, with no runs row.
const appendAsOldCode = (db: Db, event: RunEvent) =>
  db.insert(events).values({ runId: event.runId, kind: event.kind, nodeId: "nodeId" in event ? event.nodeId : null, payload: event, at: new Date().toISOString() }).run()

const start = (runId: string, trigger: unknown = {}): RunEvent => ({ kind: "run.started", runId, flowId: "f", flowVersion: 1, trigger })

const matchesEvents = (db: Db, log: SqliteEventLog) => {
  expect(log.runs()).toEqual(runsFromEvents(db))
  expect(log.spending()).toEqual(spendingFromEvents(db))
}

describe("the runs table, beside an fl0 that doesn't keep it", () => {
  it("lists the Runs and spend an older process appended, once each", () => {
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    log.append(start("a"))
    appendAsOldCode(db, start("b", { issue: { key: "PROJ-3", title: "Old" } }))
    appendAsOldCode(db, { kind: "node.finished", runId: "a", nodeId: "n", output: {}, costUsd: 0.5 })
    appendAsOldCode(db, { kind: "run.finished", runId: "a", status: "succeeded" })

    matchesEvents(db, log)
    matchesEvents(db, log)
    expect(log.runs().map(r => [r.id, r.status, r.subject])).toEqual([["b", "running", "PROJ-3 Old"], ["a", "succeeded", undefined]])
    expect(log.spending().get("a")).toEqual({ spentUsd: 0.5 })
  })

  it("takes in what an older process appended before its own event", () => {
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    log.append(start("b"))
    appendAsOldCode(db, { kind: "node.retrying", runId: "b", nodeId: "n", attempt: 1, cause: "script", delaySec: 0, reason: "red", costUsd: 0.25 })
    log.append({ kind: "node.waiting", runId: "b", nodeId: "h", until: "2030-01-01T00:00:00Z" })

    expect(db.select().from(runs).where(eq(runs.id, "b")).get()).toMatchObject({ status: "waiting", costUsd: 0.25, spentUsd: 0.25 })
    matchesEvents(db, log)
  })

  it("catches up when the database is opened", () => {
    const path = join(mkdtempSync(join(tmpdir(), "fl0-runs-")), "fl0.db")
    const db = openDb(path)
    new SqliteEventLog(db).append(start("a"))
    appendAsOldCode(db, start("b"))
    appendAsOldCode(db, { kind: "run.finished", runId: "a", status: "failed", reason: "red" })
    db.$client.close()

    const reopened = openDb(path)
    expect(reopened.select({ id: runs.id, status: runs.status }).from(runs).orderBy(runs.startedSeq).all()).toEqual([{ id: "a", status: "failed" }, { id: "b", status: "running" }])
    reopened.$client.close()
  })
})

describe("rebuildRuns", () => {
  it("empties and fills the runs table again from the events, as the events alone list them", () => {
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    log.append(start("a", { number: 4, head: "fl0/z" }))
    log.append({ kind: "node.finished", runId: "a", nodeId: "n", output: {}, costUsd: 1 })
    log.append({ kind: "run.limits", runId: "a", budgetUsd: 9, by: "sam" })
    log.append(start("b"))
    log.append({ kind: "run.finished", runId: "b", status: "failed" })
    log.append({ kind: "run.retried", runId: "b", from: "n", by: "sam" })
    log.append({ kind: "run.waiting", runId: "b", nodeIds: ["h"] })
    const right = { runs: runsFromEvents(db), spending: spendingFromEvents(db) }
    db.delete(runs).where(eq(runs.id, "a")).run()
    db.update(runs).set({ status: "succeeded", costUsd: 40 }).where(eq(runs.id, "b")).run()
    db.delete(runsSeen).run()

    rebuildRuns(db)

    expect(log.runs()).toEqual(right.runs)
    expect(log.spending()).toEqual(right.spending)
    expect(db.select().from(runsSeen).get()?.seq).toBe(log.lastSeq())
    log.append({ kind: "node.finished", runId: "a", nodeId: "m", output: {}, costUsd: 2 })
    matchesEvents(db, log)
  })

  it("is how a database with no mark of what the table has taken in is opened", () => {
    const path = join(mkdtempSync(join(tmpdir(), "fl0-runs-")), "fl0.db")
    const db = openDb(path)
    new SqliteEventLog(db).append(start("a"))
    db.delete(runs).run()
    db.delete(runsSeen).run()
    db.$client.close()

    const reopened = openDb(path)
    expect(new SqliteEventLog(reopened).runs().map(r => r.id)).toEqual(["a"])
    reopened.$client.close()
  })
})
