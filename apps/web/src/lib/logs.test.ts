import { describe, expect, it } from "vitest"
import { logsQuery, mergeEntries, type LogEntry } from "./logs.ts"

describe("logsQuery", () => {
  it("sends every filter but the Node to pick, and the page's time", () => {
    expect(logsQuery({})).toBe("/api/logs")
    expect(logsQuery({ run: "r1", level: "fail", node: "tests" }, 1000)).toBe("/api/logs?run=r1&level=fail&before=1000")
  })
})

describe("mergeEntries", () => {
  it("keeps each Run once, the newer copy first", () => {
    const run = (id: string, status: string): LogEntry => ({ kind: "run", at: 1, run: { id, flowId: "f", status, startedAt: "", costUsd: 0, quiet: false }, nodes: [] })
    const merged = mergeEntries([run("r2", "running"), run("r1", "succeeded")], [run("r1", "running"), run("r0", "failed")])

    expect(merged.map(e => (e.kind === "run" ? `${e.run.id} ${e.run.status}` : ""))).toEqual(["r2 running", "r1 succeeded", "r0 failed"])
  })
})
