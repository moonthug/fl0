import { describe, expect, it } from "vitest"
import { flowRuns, latestRun, nodeAttempts, nodeLog, type RunEventView, type RunSummary } from "./runLog.ts"

const run = (id: string, flowId: string, startedAt: string): RunSummary => ({ id, flowId, flowVersion: 1, status: "succeeded", startedAt })

describe("latestRun", () => {
  it("picks the newest Run of the Flow and ignores other Flows", () => {
    const runs = [run("a", "demo", "2026-01-01T00:00:00Z"), run("b", "other", "2026-03-01T00:00:00Z"), run("c", "demo", "2026-02-01T00:00:00Z")]

    expect(latestRun(runs, "demo")?.id).toBe("c")
  })

  it("is undefined when the Flow has no Run", () => {
    expect(latestRun([run("b", "other", "2026-03-01T00:00:00Z")], "demo")).toBeUndefined()
  })
})

describe("flowRuns", () => {
  it("lists the Flow's Runs newest first, without other Flows' Runs", () => {
    const runs = [run("a", "demo", "2026-01-01T00:00:00Z"), run("b", "other", "2026-03-01T00:00:00Z"), run("c", "demo", "2026-02-01T00:00:00Z")]

    expect(flowRuns(runs, "demo").map(r => r.id)).toEqual(["c", "a"])
  })
})

describe("nodeLog", () => {
  let seq = 0
  const ev = (e: Record<string, unknown>): RunEventView => ({ runId: "r", seq: ++seq, at: "2026-01-01T00:00:00Z", ...e }) as RunEventView
  const out = (nodeId: string, text: string) => ev({ kind: "node.log", nodeId, entry: { kind: "output", stream: "stdout", text } })

  it("is undefined for a node that did not run", () => {
    expect(nodeLog([ev({ kind: "node.started", nodeId: "a" })], "b")).toBeUndefined()
  })

  it("returns only that node's entries, its status and cost", () => {
    const events = [
      ev({ kind: "node.started", nodeId: "a" }),
      out("a", "mine"),
      out("b", "theirs"),
      ev({ kind: "node.finished", nodeId: "a", output: {}, costUsd: 0.25 }),
    ]

    expect(nodeLog(events, "a")).toEqual({ status: { kind: "finished" }, costUsd: 0.25, attempts: 1, entries: [{ kind: "output", stream: "stdout", text: "mine" }] })
  })

  it("passes an agent's transcript through as it was logged", () => {
    const transcript = [
      { kind: "text", text: "Reading the file" },
      { kind: "tool", tool: "Read", input: '{"path":"a.ts"}' },
      { kind: "tool-result", tool: "Read", text: "no such file", error: true },
    ]
    const events = [ev({ kind: "node.started", nodeId: "a" }), ...transcript.map(entry => ev({ kind: "node.log", nodeId: "a", entry })), ev({ kind: "node.finished", nodeId: "a", output: {}, costUsd: 0.1 })]

    expect(nodeLog(events, "a")?.entries).toEqual(transcript)
  })

  it("keeps only the last attempt of a node that looped", () => {
    const events = [
      ev({ kind: "node.started", nodeId: "a" }),
      out("a", "first"),
      ev({ kind: "node.failed", nodeId: "a", reason: "exited 1" }),
      ev({ kind: "node.started", nodeId: "a" }),
      out("a", "second"),
    ]

    expect(nodeLog(events, "a")).toMatchObject({ status: { kind: "running" }, attempts: 2, entries: [{ text: "second" }] })
  })

  it("reports a failed node's reason, and a waiting node's time", () => {
    expect(nodeLog([ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.failed", nodeId: "a", reason: "exited 2", costUsd: 1 })], "a")).toMatchObject({ status: { kind: "failed", reason: "exited 2" }, costUsd: 1 })
    expect(nodeLog([ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.waiting", nodeId: "a", until: "2027-01-01T00:00:00Z" })], "a")).toMatchObject({ status: { kind: "waiting", until: "2027-01-01T00:00:00Z" } })
  })

  it("gives every attempt of a node that looped, each with its own entries and status", () => {
    const events = [
      ev({ kind: "node.started", nodeId: "a" }),
      out("a", "first"),
      ev({ kind: "node.finished", nodeId: "a", output: {}, costUsd: 0.5 }),
      ev({ kind: "node.started", nodeId: "a" }),
      out("a", "second"),
      ev({ kind: "node.failed", nodeId: "a", reason: "exited 1" }),
    ]

    expect(nodeAttempts(events, "a")).toEqual([
      { status: { kind: "finished" }, costUsd: 0.5, attempts: 2, entries: [{ kind: "output", stream: "stdout", text: "first" }] },
      { status: { kind: "failed", reason: "exited 1" }, costUsd: 0, attempts: 2, entries: [{ kind: "output", stream: "stdout", text: "second" }] },
    ])
    expect(nodeAttempts(events, "b")).toEqual([])
  })
})
