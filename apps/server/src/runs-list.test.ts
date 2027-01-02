import { SqliteEventLog, openDb } from "@fl0/db"
import { describe, expect, it } from "vitest"
import { describeRuns } from "./runs-list.ts"

describe("describeRuns", () => {
  it("lists runs newest first, with any overrun beside the status", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "aaaaaaaa-1111", flowId: "ticket-to-pr", flowVersion: 3, trigger: {} })
    log.append({ kind: "run.finished", runId: "aaaaaaaa-1111", status: "succeeded", overspentUsd: 3 })
    log.append({ kind: "run.started", runId: "bbbbbbbb-2222", flowId: "pick-next", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.finished", runId: "bbbbbbbb-2222", status: "stopped" })

    const lines = describeRuns(log.runs())

    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/^bbbbbbbb-2222 {2}pick-next v1 {2}stopped {2}\S/)
    expect(lines[0]).not.toContain("over budget")
    expect(lines[1]).toMatch(/^aaaaaaaa-1111 {2}ticket-to-pr v3 {2}succeeded, over budget by \$3\.00 {2}\S/)
  })

  it("lists a retried Run once, going again and then as it ended, with what all its attempts cost", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    const runId = "cccccccc-3333"
    log.append({ kind: "run.started", runId, flowId: "ticket-to-pr", flowVersion: 2, trigger: {} })
    log.append({ kind: "node.finished", runId, nodeId: "a", output: {}, costUsd: 1.5 })
    log.append({ kind: "node.failed", runId, nodeId: "b", reason: "broke", costUsd: 2 })
    log.append({ kind: "run.finished", runId, status: "failed" })
    log.append({ kind: "run.retried", runId, from: "b", by: "alex" })

    expect(log.runs()).toMatchObject([{ id: runId, status: "running" }])

    log.append({ kind: "node.retrying", runId, nodeId: "b", attempt: 1, cause: "script", delaySec: 0, reason: "again", costUsd: 0.25 })
    log.append({ kind: "node.finished", runId, nodeId: "b", output: {}, costUsd: 1 })
    log.append({ kind: "run.finished", runId, status: "succeeded" })

    const lines = describeRuns(log.runs())
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^cccccccc-3333 {2}ticket-to-pr v2 {2}succeeded {2}\$4\.75 {2}\S/)
  })

  it("says when a Run waiting for a usage limit goes on", () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "dddddddd-4444", flowId: "ticket-to-pr", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.waiting", runId: "dddddddd-4444", nodeIds: ["build"], until: new Date(2030, 0, 1, 14, 30).toISOString() })

    expect(describeRuns(log.runs())[0]).toMatch(/ waiting until .*\b0?2:30|14:30/)
  })

  it("says so when there are no runs", () => {
    expect(describeRuns([])).toEqual(["no runs yet"])
  })
})
