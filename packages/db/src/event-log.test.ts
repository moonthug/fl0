import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import type { RunEvent } from "@fl0/engine"
import { SqliteEventLog, type RunSummary } from "./event-log.ts"
import { runsFromEvents, spendingFromEvents } from "./runs-from-events.ts"

describe("SqliteEventLog", () => {
  it("reads back a run's events in order, with their payloads", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "r1", flowId: "f", flowVersion: 1, trigger: { key: "FL0-1" } })
    log.append({ kind: "node.started", runId: "r2", nodeId: "other" })
    log.append({ kind: "node.finished", runId: "r1", nodeId: "a", output: { ok: true }, costUsd: 0.5 })

    expect(log.read("r1").map(e => [e.seq, e.kind])).toEqual([[1, "run.started"], [3, "node.finished"]])
    expect(log.read("r1")[1]).toMatchObject({ output: { ok: true }, costUsd: 0.5 })
  })

  it("reads only a Run's Events after a seq, oldest first, those another log appended too", () => {
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    const watcher = new SqliteEventLog(db)
    log.append({ kind: "run.started", runId: "r1", flowId: "f", flowVersion: 1, trigger: {} })
    watcher.append({ kind: "node.started", runId: "r2", nodeId: "other" })
    watcher.append({ kind: "node.started", runId: "r1", nodeId: "a" })
    log.append({ kind: "node.started", runId: "r1", nodeId: "b" })

    expect(log.read("r1", 1).map(e => [e.seq, e.kind])).toEqual([[3, "node.started"], [4, "node.started"]])
    expect(log.read("r1", 4)).toEqual([])
  })

  it("lists what another log on the same database appended", () => {
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    const watcher = new SqliteEventLog(db)
    log.append({ kind: "run.started", runId: "r1", flowId: "f", flowVersion: 1, trigger: {} })
    expect(log.runs()[0]!.status).toBe("running")

    watcher.append({ kind: "run.finished", runId: "r1", status: "succeeded" })
    expect(log.runs()[0]!.status).toBe("succeeded")
  })

  it("fills in the rest of each Run's family that a page leaves out, up and down at any depth, each once", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    const start = (runId: string, parent?: string) => log.append({ kind: "run.started", runId, flowId: "f", flowVersion: 1, trigger: {}, ...(parent && { parent: { runId: parent, nodeId: "sub" } }) })
    start("p")
    start("c1", "p")
    start("deep", "c1")
    start("other")
    start("c2", "p")

    const family = (...runIds: string[]) => log.withFamilies(log.runs({ runIds })).map(r => r.id).sort()
    expect(family("p", "c2")).toEqual(["c1", "c2", "deep", "p"])
    expect(family("deep")).toEqual(["c1", "c2", "deep", "p"])
    expect(family("other")).toEqual(["other"])
    expect(log.withFamilies([])).toEqual([])
  })

  it("lists a child Run whose parent was never logged, without one", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "c", flowId: "f", flowVersion: 1, trigger: {}, parent: { runId: "gone", nodeId: "sub" } })

    expect(log.withFamilies(log.runs()).map(r => r.id)).toEqual(["c"])
  })

  it("keeps a Run's row in step with its events, as the events alone would list it", () => {
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    const parent = { runId: "p", nodeId: "sub", index: 0, visit: 0 }
    log.append({ kind: "run.started", runId: "p", flowId: "f", flowVersion: 1, trigger: { number: 7, head: "fl0/x" } })
    const steps: [RunEvent, Partial<RunSummary>][] = [
      [{ kind: "run.started", runId: "r", flowId: "f", flowVersion: 3, flowHash: "abc", trigger: { issue: { key: "PROJ-1", title: "  Do   the thing " } }, parent }, { status: "running", subject: "PROJ-1 Do the thing", parent }],
      [{ kind: "node.finished", runId: "r", nodeId: "a", output: {}, costUsd: 0.5 }, { status: "running", costUsd: 0.5 }],
      [{ kind: "run.limits", runId: "r", budgetUsd: 4, by: "sam" }, { status: "running" }],
      [{ kind: "node.waiting", runId: "r", nodeId: "h", until: "2030-01-01T00:00:00Z" }, { status: "waiting" }],
      [{ kind: "node.started", runId: "r", nodeId: "b" }, { status: "running" }],
      [{ kind: "run.finished", runId: "r", status: "failed", reason: "red" }, { status: "failed", reason: "red" }],
      [{ kind: "run.retried", runId: "r", from: "b", by: "sam" }, { status: "running" }],
      [{ kind: "node.retrying", runId: "r", nodeId: "b", attempt: 1, cause: "script", delaySec: 0, reason: "red", costUsd: 0.25 }, { status: "running", costUsd: 0.75 }],
      [{ kind: "run.finished", runId: "r", status: "succeeded", overspentUsd: 1.5 }, { status: "succeeded", overspentUsd: 1.5 }],
    ]

    for (const [event, expected] of steps) {
      log.append(event)
      const row = log.runs({ runId: "r" })[0]!
      expect(row, event.kind).toMatchObject(expected)
      expect(log.runs(), event.kind).toEqual(runsFromEvents(db))
      expect(log.spending(), event.kind).toEqual(spendingFromEvents(db))
    }
    expect(log.runs({ runId: "r" })[0]).toMatchObject({ flowHash: "abc", flowVersion: 3, finishedAt: expect.any(String) })
    expect(log.runs({ runId: "p" })[0]).toMatchObject({ subject: "#7 fl0/x" })
    expect(log.runs({ runId: "p" })[0]).not.toHaveProperty("costUsd")
    expect(log.spending().get("r")).toEqual({ spentUsd: 0.75, budgetUsd: 4 })
  })

  it("leaves no event behind when the Run's row can't be updated", () => {
    const db = openDb(":memory:")
    const log = new SqliteEventLog(db)
    log.append({ kind: "run.started", runId: "r", flowId: "f", flowVersion: 1, trigger: {} })
    db.$client.exec("CREATE TRIGGER refuse BEFORE UPDATE ON runs BEGIN SELECT raise(ABORT, 'refused'); END")

    expect(() => log.append({ kind: "run.finished", runId: "r", status: "succeeded" })).toThrow(/refused/)
    expect(log.read("r").map(e => e.kind)).toEqual(["run.started"])
  })

  it("finds a Run's child Runs, oldest first, and lists each with its parent", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    const start = (runId: string, parent?: { runId: string; nodeId: string; index: number; visit: number }) => log.append({ kind: "run.started", runId, flowId: "f", flowVersion: 1, trigger: {}, ...(parent && { parent }) })
    start("p")
    start("c1", { runId: "p", nodeId: "sub", index: 0, visit: 0 })
    start("other")
    start("c2", { runId: "p", nodeId: "sub", index: 1, visit: 0 })
    start("elsewhere", { runId: "other", nodeId: "sub", index: 0, visit: 0 })

    expect(log.children("p").map(c => [c.runId, c.parent?.index, c.seq])).toEqual([["c1", 0, 2], ["c2", 1, 4]])
    expect(log.children("c1")).toEqual([])
    expect(log.runs().map(r => [r.id, r.parent?.runId])).toEqual([["elsewhere", "other"], ["c2", "p"], ["other", undefined], ["c1", "p"], ["p", undefined]])
  })

  it("tells subscribers about new events of their run only", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    const seen: string[] = []
    log.subscribe("r1", e => seen.push(e.kind))

    log.append({ kind: "node.started", runId: "r1", nodeId: "a" })
    log.append({ kind: "node.started", runId: "r2", nodeId: "b" })

    expect(seen).toEqual(["node.started"])
  })

  it("lists runs newest first, with their status from the events", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    const start = (runId: string) => log.append({ kind: "run.started", runId, flowId: "f", flowVersion: 2, trigger: {} })
    start("done")
    log.append({ kind: "node.started", runId: "done", nodeId: "a" })
    const finished = log.append({ kind: "run.finished", runId: "done", status: "stuck" })
    start("waiting")
    log.append({ kind: "node.waiting", runId: "waiting", nodeId: "a", until: "2030-01-01T00:00:00Z" })
    start("running")
    log.append({ kind: "node.started", runId: "running", nodeId: "a" })

    expect(log.runs().map(r => [r.id, r.status])).toEqual([["running", "running"], ["waiting", "waiting"], ["done", "stuck"]])
    expect(log.runs()[2]).toEqual({ id: "done", flowId: "f", flowVersion: 2, status: "stuck", startedAt: expect.any(String), finishedAt: finished.at })
    expect(log.runs()[0]).not.toHaveProperty("finishedAt")
    expect(log.runs()[2]).not.toHaveProperty("overspentUsd")
  })

  it("lists how far a run went over its budget", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "over", flowId: "f", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.finished", runId: "over", status: "succeeded", overspentUsd: 1.5 })

    expect(log.runs()[0]).toMatchObject({ id: "over", status: "succeeded", overspentUsd: 1.5 })
  })

  it("says what each run is about, from the trigger that started it", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    const start = (runId: string, trigger: unknown) => log.append({ kind: "run.started", runId, flowId: "f", flowVersion: 1, trigger })
    start("ticket", { issue: { key: "FL0-64", title: "Edge ids follow the node id rule" } })
    start("pr", { number: 72, head: "fl0/tests-no-real-credentials" })
    start("manual", {})

    expect(log.runs().map(r => [r.id, r.subject])).toEqual([["manual", undefined], ["pr", "#72 fl0/tests-no-real-credentials"], ["ticket", "FL0-64 Edge ids follow the node id rule"]])
    expect(log.runs()[0]).not.toHaveProperty("subject")
  })

  it("sums each Run's spend and finds the Run budget its latest run.limits set, in two queries for every Run", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "r1", flowId: "f", flowVersion: 1, trigger: {} })
    log.append({ kind: "node.retrying", runId: "r1", nodeId: "a", attempt: 1, cause: "script", delaySec: 0, reason: "red", costUsd: 1.25 })
    log.append({ kind: "node.failed", runId: "r1", nodeId: "a", reason: "red" })
    log.append({ kind: "node.finished", runId: "r1", nodeId: "b", output: {}, costUsd: 2 })
    log.append({ kind: "run.limits", runId: "r1", budgetUsd: 20, by: "sam" })
    log.append({ kind: "run.limits", runId: "r1", nodes: { a: { maxAttempts: 4 } }, by: "sam" })
    log.append({ kind: "run.limits", runId: "r1", budgetUsd: 25, by: "kim" })
    log.append({ kind: "run.started", runId: "r2", flowId: "f", flowVersion: 1, trigger: {} })

    expect(log.spending()).toEqual(new Map([["r1", { spentUsd: 3.25, budgetUsd: 25 }], ["r2", { spentUsd: 0 }]]))
  })
})

describe("touchedSince", () => {
  it("names the Runs with events after a seq, and the last seq, for a follower in any process", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    expect(log.touchedSince(0)).toEqual({ runIds: [], seq: 0 })
    log.append({ kind: "node.started", runId: "r1", nodeId: "a" })
    const { seq } = log.touchedSince(0)
    log.append({ kind: "node.started", runId: "r2", nodeId: "a" })
    log.append({ kind: "node.finished", runId: "r2", nodeId: "a", output: {}, costUsd: 0 })

    expect(log.touchedSince(seq)).toEqual({ runIds: ["r2"], seq: 3 })
    expect(log.touchedSince(3)).toEqual({ runIds: [], seq: 3 })
    expect(log.lastSeq()).toBe(3)
  })
})

describe("runs, narrowed", () => {
  it("lists only the Runs of a Flow, a Run by id or prefix, or started before a time, newest first", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "a1", flowId: "ticket-to-pr", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.started", runId: "b1", flowId: "pick-next", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.started", runId: "a2", flowId: "ticket-to-pr", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.finished", runId: "a2", status: "failed" })
    const ids = (filter: Parameters<SqliteEventLog["runs"]>[0]) => log.runs(filter).map(r => r.id)

    expect(ids({ flowId: "ticket-to-pr" })).toEqual(["a2", "a1"])
    expect(ids({ runId: "b1" })).toEqual(["b1"])
    expect(ids({ runId: "a" })).toEqual(["a2", "a1"])
    expect(ids({ before: Date.now() + 1000 })).toEqual(["a2", "b1", "a1"])
    expect(ids({ before: 0 })).toEqual([])
    expect(ids({ since: 0 })).toEqual(["a2", "b1", "a1"])
    expect(ids({ since: Date.now() + 1000 })).toEqual([])
    expect(ids({ flowVersion: 99 })).toEqual([])
    expect(log.runs({ runId: "a2" })[0]).toMatchObject({ status: "failed" })
    expect(ids({})).toEqual(["a2", "b1", "a1"])
    expect(ids({ runIds: ["a1"] })).toEqual(["a1"])
    expect(ids({ runIds: ["a2", "b1"], flowId: "ticket-to-pr" })).toEqual(["a2"])
    expect(ids({ runIds: [] })).toEqual([])
  })

  it("names the Runs with an event of the given kinds", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "node.failed", runId: "r1", nodeId: "a", reason: "x", cause: "error" })
    log.append({ kind: "node.started", runId: "r2", nodeId: "a" })

    expect([...log.runsWith(["node.failed", "node.retrying"])]).toEqual(["r1"])
    log.append({ kind: "node.failed", runId: "r3", nodeId: "a", reason: "x", cause: "error" })
    expect([...log.runsWith(["node.failed"], ["r3", "r2"])]).toEqual(["r3"])
    expect([...log.runsWith(["node.failed"], [])]).toEqual([])
  })
})

describe("childEnds", () => {
  const started = (runId: string, parent?: { runId: string; nodeId: string }): RunEvent => ({ kind: "run.started", runId, flowId: "f", flowVersion: 1, trigger: {}, ...(parent && { parent }) })

  it("names the End Node a child Run reached, its reason and the last pull request its outputs link to", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append(started("p"))
    log.append(started("c", { runId: "p", nodeId: "review" }))
    log.append({ kind: "node.finished", runId: "c", nodeId: "pr", output: { url: "https://github.com/o/r/pull/12" }, costUsd: 0 })
    log.append({ kind: "node.finished", runId: "c", nodeId: "pr", output: { url: "https://github.com/o/r/pull/199" }, costUsd: 0 })
    log.append({ kind: "node.finished", runId: "c", nodeId: "end-done", output: { outcome: "succeeded", reason: "all good" }, costUsd: 0 })

    expect(log.childEnds(["p", "c"])).toEqual(new Map([["c", { endNodeId: "end-done", endReason: "all good", pr: 199 }]]))
  })

  it("leaves out a pull request the child Run was only handed, by its trigger Node", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append(started("c", { runId: "p", nodeId: "review" }))
    log.append({ kind: "node.started", runId: "c", nodeId: "start" })
    log.append({ kind: "node.finished", runId: "c", nodeId: "start", output: { url: "https://github.com/o/r/pull/200" }, costUsd: 0 })
    log.append({ kind: "node.finished", runId: "c", nodeId: "review", output: { said: "looked at https://github.com/o/r/pull/200" }, costUsd: 0 })
    log.append({ kind: "node.finished", runId: "c", nodeId: "post", output: { url: "https://github.com/o/r/pull/201#pullrequestreview-9" }, costUsd: 0 })
    log.append({ kind: "node.finished", runId: "c", nodeId: "end-approved", output: { outcome: "succeeded" }, costUsd: 0 })

    expect(log.childEnds(["c"])).toEqual(new Map([["c", { endNodeId: "end-approved" }]]))
  })

  it("has nothing for a child Run that reached no End Node and linked no pull request", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append(started("c", { runId: "p", nodeId: "review" }))
    log.append({ kind: "node.finished", runId: "c", nodeId: "build", output: { ok: true }, costUsd: 0 })

    expect(log.childEnds(["c"])).toEqual(new Map([["c", {}]]))
  })
})
