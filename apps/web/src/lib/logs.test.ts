import { describe, expect, it } from "vitest"
import { logsQuery, mergeEntries, type LogEntry } from "./logs.ts"

describe("logsQuery", () => {
  it("sends every filter but the Node to pick, and the page's time", () => {
    expect(logsQuery({})).toBe("/api/logs")
    expect(logsQuery({ run: "r1", level: "fail", node: "tests" }, "c1")).toBe("/api/logs?run=r1&level=fail&cursor=c1")
  })
})

describe("mergeEntries", () => {
  it("keeps each Run once, the newer copy first", () => {
    const run = (id: string, status: string): LogEntry => ({ kind: "run", at: 1, run: { id, flowId: "f", status, startedAt: "", costUsd: 0, quiet: false }, nodes: [] })
    const merged = mergeEntries([run("r2", "running"), run("r1", "succeeded")], [run("r1", "running"), run("r0", "failed")])

    expect(merged.map(e => (e.kind === "run" ? `${e.run.id} ${e.run.status}` : ""))).toEqual(["r2 running", "r1 succeeded", "r0 failed"])
  })

  it("keeps the copy of a Run further along, even when it is the older argument", () => {
    const run = (status: string, seq: number): LogEntry => ({ kind: "run", at: 1, seq, run: { id: "r1", flowId: "f", status, startedAt: "", costUsd: 0, quiet: false }, nodes: [] })
    const status = (entries: LogEntry[]) => entries.map(e => (e.kind === "run" ? e.run.status : ""))

    expect(status(mergeEntries([run("running", 4)], [run("failed", 9)]))).toEqual(["failed"])
    expect(status(mergeEntries([run("failed", 9)], [run("running", 4)]))).toEqual(["failed"])
  })
})
