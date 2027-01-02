import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { RunEvent } from "@fl0/engine"
import { eq } from "drizzle-orm"
import { describe, expect, it } from "vitest"
import { openDb, type Db } from "./client.ts"
import { SqliteEventLog } from "./event-log.ts"
import { runsFromEvents, spendingFromEvents } from "./runs-from-events.ts"
import { rebuildRuns, runStatsRows } from "./runs-table.ts"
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
  it("names a Run by its title, and still does once rebuilt from the events", () => {
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    log.append({ ...start("a"), title: "Acme report" } as RunEvent)
    log.append({ ...start("b", { issue: { key: "PROJ-3" } }), title: "Weekly" } as RunEvent)

    matchesEvents(db, log)
    rebuildRuns(db)
    matchesEvents(db, log)
    expect(log.runs().map(r => r.subject)).toEqual(["Weekly", "Acme report"])
  })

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

  it("keeps a Run waiting through events that don't resume its work", () => {
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    log.append(start("a"))
    log.append({ kind: "node.waiting", runId: "a", nodeId: "h", until: "2030-01-01T00:00:00Z" })
    log.append({ kind: "run.waiting", runId: "a", nodeIds: ["h"] })
    log.append({ kind: "channel.failed", runId: "a", nodeId: "h", channel: "slack", reason: "down" })
    log.append({ kind: "node.log", runId: "a", nodeId: "h", entry: { at: 0, type: "text", text: "asked" } as never })
    log.append({ kind: "run.limits", runId: "a", budgetUsd: 9, by: "sam" })

    expect(log.runs({ runId: "a" })[0]?.status).toBe("waiting")
    expect(runsFromEvents(db, { runId: "a" })[0]?.status).toBe("waiting")
    rebuildRuns(db)
    expect(log.runs({ runId: "a" })[0]?.status).toBe("waiting")

    log.append({ kind: "node.answered", runId: "a", nodeId: "h", answer: { text: "ok" } as never })
    expect(log.runs({ runId: "a" })[0]?.status).toBe("running")
    matchesEvents(db, log)
  })

  it("keeps when a Run waiting for a time goes on, until it does", () => {
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    const until = "2030-01-01T00:00:00.000Z"
    log.append(start("a"))
    log.append({ kind: "run.waiting", runId: "a", nodeIds: ["n"], until })
    log.append({ kind: "node.log", runId: "a", nodeId: "n", entry: { kind: "text", text: "late line" } })
    expect(log.run("a")).toMatchObject({ status: "waiting", pausedUntil: until })
    matchesEvents(db, log)
    rebuildRuns(db)
    expect(log.run("a")?.pausedUntil).toBe(until)

    log.append({ kind: "run.resumed", runId: "a" })
    expect(log.run("a")).toMatchObject({ status: "running" })
    expect(log.run("a")).not.toHaveProperty("pausedUntil")
    matchesEvents(db, log)

    log.append({ kind: "run.waiting", runId: "a", nodeIds: ["n"], until })
    log.append({ kind: "run.finished", runId: "a", status: "stopped" })
    expect(log.run("a")).not.toHaveProperty("pausedUntil")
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

describe("the per-Run stats the runs table keeps", () => {
  const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
  // A log on a clock the test sets, so waiting and node times are exact.
  let clock = 0
  const clocked = (db: Db) => new SqliteEventLog(db, () => new Date(at(clock)))
  const appendAt = (_db: Db, log: SqliteEventLog, event: RunEvent, min: number) => {
    clock = min
    log.append(event)
  }
  const stats = (db: Db) => {
    const { runs: rows, nodes } = runStatsRows(db)
    return { rows: rows.toSorted((a, b) => a.id.localeCompare(b.id)), nodes: nodes.toSorted((a, b) => `${a.runId}/${a.nodeId}`.localeCompare(`${b.runId}/${b.nodeId}`)) }
  }

  it("keeps waiting time, rework, tokens and node figures live as a rebuild makes them, retries included", () => {
    const db = openDb(":memory:")
    const log = clocked(db)
    const live: [RunEvent, number][] = [
      [start("a"), 0],
      [{ kind: "node.started", runId: "a", nodeId: "build" }, 1],
      [{ kind: "node.retrying", runId: "a", nodeId: "build", attempt: 1, cause: "script", delaySec: 0, reason: "red", costUsd: 0.25 }, 3],
      [{ kind: "node.started", runId: "a", nodeId: "build" }, 4],
      [{ kind: "node.finished", runId: "a", nodeId: "build", output: {}, costUsd: 0.5, usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1 } } as RunEvent, 7],
      [{ kind: "edge.taken", runId: "a", edgeId: "review-fail", traversal: 1 }, 7],
      [{ kind: "edge.taken", runId: "a", edgeId: "review-fail", traversal: 2 }, 7],
      [{ kind: "node.started", runId: "a", nodeId: "ask" }, 8],
      [{ kind: "node.waiting", runId: "a", nodeId: "ask", until: "2030-01-01T00:00:00Z" }, 8],
      [{ kind: "run.waiting", runId: "a", nodeIds: ["ask"] }, 9],
      // Neither ends the wait on the person: nothing goes on until the answer.
      [{ kind: "channel.failed", runId: "a", nodeId: "ask", channel: "slack", reason: "down" }, 10],
      [{ kind: "node.log", runId: "a", nodeId: "ask", entry: { at: 0, type: "text", text: "asked" } as never }, 11],
      [{ kind: "node.answered", runId: "a", nodeId: "ask", answer: { text: "ok" } as never }, 18],
      [{ kind: "node.failed", runId: "a", nodeId: "ask", reason: "no", cause: "error", costUsd: 0.1 }, 20],
      [{ kind: "run.finished", runId: "a", status: "failed" }, 20],
      [start("b"), 30],
      [{ kind: "node.waiting", runId: "b", nodeId: "ask", until: "2030-01-01T00:00:00Z" }, 31],
      // A person is asked while another branch works: the wait starts once only waiting nodes are left.
      [start("c"), 40],
      [{ kind: "node.waiting", runId: "c", nodeId: "ask", until: "2030-01-01T00:00:00Z" }, 40],
      [{ kind: "node.started", runId: "c", nodeId: "work" }, 40],
      [{ kind: "node.finished", runId: "c", nodeId: "work", output: {}, costUsd: 0 }, 45],
      [{ kind: "run.waiting", runId: "c", nodeIds: ["ask"] }, 45],
      [{ kind: "node.answered", runId: "c", nodeId: "ask", answer: { text: "ok" } as never }, 50],
      // Failed, then retried three days later: the days it sat finished aren't the Run's time.
      [start("d"), 60],
      [{ kind: "node.started", runId: "d", nodeId: "work" }, 60],
      [{ kind: "node.failed", runId: "d", nodeId: "work", reason: "red", cause: "script" }, 65],
      [{ kind: "run.finished", runId: "d", status: "failed" }, 65],
      [{ kind: "run.retried", runId: "d", from: "work", by: "sam" }, 65 + 3 * 1440],
      [{ kind: "node.started", runId: "d", nodeId: "work" }, 65 + 3 * 1440],
      [{ kind: "node.finished", runId: "d", nodeId: "work", output: {}, costUsd: 0 }, 70 + 3 * 1440],
      [{ kind: "run.finished", runId: "d", status: "succeeded" }, 70 + 3 * 1440],
      // A human node nobody answers takes its timeout edge, with no node.failed after.
      [start("e"), 100],
      [{ kind: "node.started", runId: "e", nodeId: "ask" }, 100],
      [{ kind: "node.waiting", runId: "e", nodeId: "ask", until: "2030-01-01T00:00:00Z" }, 100],
      [{ kind: "run.waiting", runId: "e", nodeIds: ["ask"] }, 100],
      [{ kind: "node.timed-out", runId: "e", nodeId: "ask", reason: "no answer", port: "timeout" }, 130],
      [{ kind: "edge.taken", runId: "e", edgeId: "ask-timeout", traversal: 1 }, 130],
    ]
    for (const [event, min] of live) appendAt(db, log, event, min)
    const kept = stats(db)

    expect(kept.rows.find(r => r.id === "a")).toMatchObject({ waitingMs: 9 * 60_000, reworked: true, tokens: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1 }, costUsd: 0.85 })
    expect(kept.rows.find(r => r.id === "b")).toMatchObject({ status: "waiting", waitingMs: 0, reworked: false })
    expect(kept.rows.find(r => r.id === "b")!.tokens).toBeUndefined()
    expect(kept.rows.find(r => r.id === "c")).toMatchObject({ waitingMs: 5 * 60_000 })
    expect(kept.rows.find(r => r.id === "d")).toMatchObject({ status: "succeeded", waitingMs: 3 * 1440 * 60_000 })
    expect(kept.nodes.find(n => n.runId === "d")).toMatchObject({ timeMs: 10 * 60_000, failures: 1 })
    expect(kept.rows.find(r => r.id === "e")).toMatchObject({ waitingMs: 30 * 60_000 })
    expect(kept.nodes.find(n => n.runId === "e")).toEqual({ runId: "e", nodeId: "ask", costUsd: 0, timeMs: 30 * 60_000, failures: 0 })
    expect(kept.nodes.filter(n => n.runId === "a")).toEqual([
      { runId: "a", nodeId: "ask", costUsd: 0.1, timeMs: 12 * 60_000, failures: 1 },
      { runId: "a", nodeId: "build", costUsd: 0.75, timeMs: 5 * 60_000, failures: 0 },
    ])

    rebuildRuns(db)
    expect(stats(db)).toEqual(kept)
  })

  it("lists only the Runs started since a time, with their nodes", () => {
    const db = openDb(":memory:")
    const log = clocked(db)
    appendAt(db, log, start("old"), 0)
    appendAt(db, log, { kind: "node.started", runId: "old", nodeId: "n" }, 0)
    appendAt(db, log, { kind: "node.finished", runId: "old", nodeId: "n", output: {}, costUsd: 1 }, 1)
    appendAt(db, log, start("new"), 60)
    appendAt(db, log, { kind: "node.started", runId: "new", nodeId: "n" }, 60)

    const since = runStatsRows(db, { since: at(30) })
    expect(since.runs.map(r => r.id)).toEqual(["new"])
    expect(since.nodes.map(n => n.runId)).toEqual(["new"])
  })
})
