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

  it("says so when there are no runs", () => {
    expect(describeRuns([])).toEqual(["no runs yet"])
  })
})
