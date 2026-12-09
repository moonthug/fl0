import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { SqliteEventLog } from "./event-log.ts"

describe("SqliteEventLog", () => {
  it("reads back a run's events in order, with their payloads", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "r1", flowId: "f", flowVersion: 1, trigger: { key: "FL0-1" } })
    log.append({ kind: "node.started", runId: "r2", nodeId: "other" })
    log.append({ kind: "node.finished", runId: "r1", nodeId: "a", output: { ok: true }, costUsd: 0.5 })

    expect(log.read("r1").map(e => [e.seq, e.kind])).toEqual([[1, "run.started"], [3, "node.finished"]])
    expect(log.read("r1")[1]).toMatchObject({ output: { ok: true }, costUsd: 0.5 })
  })

  it("tells subscribers about new events of their run only", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    const seen: string[] = []
    log.subscribe("r1", e => seen.push(e.kind))

    log.append({ kind: "node.started", runId: "r1", nodeId: "a" })
    log.append({ kind: "node.started", runId: "r2", nodeId: "b" })

    expect(seen).toEqual(["node.started"])
  })
})
