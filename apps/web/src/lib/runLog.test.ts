import { describe, expect, it, vi } from "vitest"
import { flowRuns, newestNodeRun, nodeAttempts, nodeSpentUsd, overrunOf, passAttempts, runLabel, type RunEventView, type RunSummary } from "./runLog.ts"

const run = (id: string, flowId: string, startedAt: string): RunSummary => ({ id, flowId, flowVersion: 1, status: "succeeded", startedAt })

let seq = 0
const ev = (e: Record<string, unknown>): RunEventView => ({ runId: "r", seq: ++seq, at: "2026-01-01T00:00:00Z", ...e }) as RunEventView
const out = (nodeId: string, text: string) => ev({ kind: "node.log", nodeId, entry: { kind: "output", stream: "stdout", text } })

describe("overrunOf", () => {
  it("says how far a Run went over its budget, and nothing for a Run inside it", () => {
    expect(overrunOf({ ...run("a", "demo", "2026-01-01T00:00:00Z"), overspentUsd: 3 })).toBe("Over budget by $3.00")
    expect(overrunOf(run("a", "demo", "2026-01-01T00:00:00Z"))).toBeUndefined()
  })
})

describe("runLabel", () => {
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

  it("names a Run by id, status and start, spaced around each separator", () => {
    const r = run("aaaaaaaa-1", "demo", "2026-12-17T10:00:00Z")
    expect(runLabel(r, true)).toBe(`latest · aaaaaaaa · succeeded · ${when(r.startedAt)}`)
    expect(runLabel(r, false)).toBe(`aaaaaaaa · succeeded · ${when(r.startedAt)}`)
  })

  it("marks a Run that went over its budget", () => {
    const r = { ...run("aaaaaaaa-1", "demo", "2026-12-17T10:00:00Z"), overspentUsd: 3 }
    expect(runLabel(r, false)).toBe(`aaaaaaaa · succeeded ⚠ · ${when(r.startedAt)}`)
  })
})

describe("flowRuns", () => {
  it("lists the Flow's Runs newest first, without other Flows' Runs", () => {
    const runs = [run("a", "demo", "2026-01-01T00:00:00Z"), run("b", "other", "2026-03-01T00:00:00Z"), run("c", "demo", "2026-02-01T00:00:00Z")]

    expect(flowRuns(runs, "demo").map(r => r.id)).toEqual(["c", "a"])
  })

  it("is empty when the Flow has no Run", () => {
    expect(flowRuns([run("b", "other", "2026-03-01T00:00:00Z")], "demo")).toEqual([])
  })
})

describe("passAttempts", () => {
  it("doesn't count a try that met a usage limit", () => {
    const start = () => ev({ kind: "node.started", nodeId: "a" })
    expect(passAttempts([start(), ev({ kind: "node.retrying", nodeId: "a", reason: "limit", until: "2026-01-01T02:00:00Z" }), start()], "a")).toBe(1)
  })

  const started = (nodeId = "a") => ev({ kind: "node.started", nodeId })
  const retrying = (nodeId = "a") => ev({ kind: "node.retrying", nodeId, reason: "exited 1" })
  const finished = (nodeId = "a") => ev({ kind: "node.finished", nodeId, costUsd: 0 })

  it("counts the attempts of one pass with retries", () => {
    expect(passAttempts([started(), retrying(), started()], "a")).toBe(2)
  })

  it("counts only the current pass of a Node a loop sent back", () => {
    expect(passAttempts([started(), finished(), started()], "a")).toBe(1)
  })

  it("counts the retries of the second pass", () => {
    expect(passAttempts([started(), finished(), started(), retrying(), started()], "a")).toBe(2)
  })

  it("counts the pass that just finished when the Node has not started again", () => {
    expect(passAttempts([started(), retrying(), started(), finished()], "a")).toBe(2)
  })

  it("ignores other Nodes' events", () => {
    expect(passAttempts([started(), started("b"), finished("b"), started("b"), retrying(), started()], "a")).toBe(2)
  })

  it("is 0 for a Node that did not run", () => {
    expect(passAttempts([started("b")], "a")).toBe(0)
  })
})

describe("nodeSpentUsd", () => {
  it("sums what the Node's attempts cost, a retried one's included, and no other Node's", () => {
    const events = [
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.retrying", nodeId: "a", reason: "tests red", costUsd: 2 }),
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.failed", nodeId: "a", reason: "exited 1", costUsd: 1.5 }),
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.finished", nodeId: "a", costUsd: 0.5 }),
      ev({ kind: "node.finished", nodeId: "b", costUsd: 9 }),
    ]
    expect(nodeSpentUsd(events, "a")).toBe(4)
  })
})

describe("nodeAttempts", () => {
  const tokens = { input: 100, output: 20, cacheRead: 300, cacheWrite: 50 }

  it("records the tokens each attempt used, from its retrying, failed or finished event", () => {
    const events = [
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.retrying", nodeId: "a", reason: "tests red", costUsd: 2, tokens: { ...tokens, input: 1 } }),
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.failed", nodeId: "a", reason: "exited 1", costUsd: 1, tokens: { ...tokens, input: 2 } }),
      ev({ kind: "node.started", nodeId: "a" }),
      ev({ kind: "node.finished", nodeId: "a", costUsd: 0.5, tokens }),
    ]
    expect(nodeAttempts(events, "a").map(a => a.tokens?.input)).toEqual([1, 2, 100])
  })

  it("marks an attempt that will be retried as ended, while it still reads as running", () => {
    const events = [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.retrying", nodeId: "a", reason: "tests red", costUsd: 2 })]
    expect(nodeAttempts(events, "a")[0]).toMatchObject({ status: { kind: "running" }, ended: true })
  })

  it("leaves tokens unset, not 0, for an event from before they were recorded", () => {
    const events = [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.finished", nodeId: "a", costUsd: 0.5 })]
    expect(nodeAttempts(events, "a")[0]!.tokens).toBeUndefined()
  })

  it("keeps a retried attempt's tokens when an aborted backoff then fails it with none", () => {
    const events = [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.retrying", nodeId: "a", reason: "tests red", costUsd: 2, tokens }), ev({ kind: "node.failed", nodeId: "a", reason: "stopped" })]
    expect(nodeAttempts(events, "a")[0]!.tokens).toEqual(tokens)
  })

  it("keeps what a retried attempt cost", () => {
    const events = [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.retrying", nodeId: "a", reason: "tests red", costUsd: 2 }), ev({ kind: "node.started", nodeId: "a" })]
    expect(nodeAttempts(events, "a").map(a => a.costUsd)).toEqual([2, 0])
  })

  it("keeps a retried attempt's cost when an aborted backoff then fails it with none", () => {
    const events = [ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.retrying", nodeId: "a", reason: "tests red", costUsd: 2 }), ev({ kind: "node.failed", nodeId: "a", reason: "stopped" })]
    expect(nodeAttempts(events, "a").map(a => a.costUsd)).toEqual([2])
  })


  it("is empty for a node that did not run", () => {
    expect(nodeAttempts([ev({ kind: "node.started", nodeId: "a" })], "b")).toEqual([])
  })

  it("returns only that node's entries, its status and cost", () => {
    const events = [
      ev({ kind: "node.started", nodeId: "a" }),
      out("a", "mine"),
      out("b", "theirs"),
      ev({ kind: "node.finished", nodeId: "a", output: {}, costUsd: 0.25 }),
    ]

    expect(nodeAttempts(events, "a")).toEqual([{ status: { kind: "finished" }, costUsd: 0.25, entries: [{ kind: "output", stream: "stdout", text: "mine" }] }])
  })

  it("passes an agent's transcript through as it was logged", () => {
    const transcript = [
      { kind: "text", text: "Reading the file" },
      { kind: "tool", tool: "Read", input: '{"path":"a.ts"}' },
      { kind: "tool-result", tool: "Read", text: "no such file", error: true },
    ]
    const events = [ev({ kind: "node.started", nodeId: "a" }), ...transcript.map(entry => ev({ kind: "node.log", nodeId: "a", entry })), ev({ kind: "node.finished", nodeId: "a", output: {}, costUsd: 0.1 })]

    expect(nodeAttempts(events, "a")[0]?.entries).toEqual(transcript)
  })

  it("reports a failed node's reason, and a waiting node's time", () => {
    expect(nodeAttempts([ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.failed", nodeId: "a", reason: "exited 2", costUsd: 1 })], "a")[0]).toMatchObject({ status: { kind: "failed", reason: "exited 2" }, costUsd: 1 })
    expect(nodeAttempts([ev({ kind: "node.started", nodeId: "a" }), ev({ kind: "node.waiting", nodeId: "a", until: "2027-01-01T00:00:00Z" })], "a")[0]).toMatchObject({ status: { kind: "waiting", until: "2027-01-01T00:00:00Z" } })
  })

  it("keeps every attempt of a node a loop sent back, each with its own entries and status", () => {
    const events = [
      ev({ kind: "node.started", nodeId: "a" }),
      out("a", "first"),
      ev({ kind: "node.finished", nodeId: "a", output: {}, costUsd: 0.5 }),
      ev({ kind: "node.started", nodeId: "a" }),
      out("a", "second"),
      ev({ kind: "node.failed", nodeId: "a", reason: "exited 1" }),
      ev({ kind: "node.started", nodeId: "a" }),
      out("a", "third"),
    ]

    expect(nodeAttempts(events, "a")).toEqual([
      { status: { kind: "finished" }, costUsd: 0.5, entries: [{ kind: "output", stream: "stdout", text: "first" }] },
      { status: { kind: "failed", reason: "exited 1" }, costUsd: 0, entries: [{ kind: "output", stream: "stdout", text: "second" }] },
      { status: { kind: "running" }, costUsd: 0, entries: [{ kind: "output", stream: "stdout", text: "third" }] },
    ])
  })
})

describe("newestNodeRun", () => {
  const ran = (nodeId: string, text: string) => [ev({ kind: "node.started", nodeId }), out(nodeId, text), ev({ kind: "node.finished", nodeId, output: {}, costUsd: 0 })]
  const runs = [run("new", "demo", "2026-03-01T00:00:00Z"), run("mid", "demo", "2026-02-01T00:00:00Z"), run("old", "demo", "2026-01-01T00:00:00Z")]

  it("is the newest Run when the node ran in it", async () => {
    const read = vi.fn(async (id: string) => ran("a", id))

    expect(await newestNodeRun(runs, "a", read)).toMatchObject({ run: { id: "new" }, attempts: [{ entries: [{ text: "new" }] }] })
    expect(read.mock.calls).toEqual([["new"]])
  })

  it("falls back past a newer Run that has not reached the node, to its finished log in an earlier one", async () => {
    const events: Record<string, RunEventView[]> = { new: ran("start", "-"), mid: ran("a", "earlier"), old: ran("a", "oldest") }
    const read = vi.fn(async (id: string) => events[id]!)

    expect(await newestNodeRun(runs, "a", read)).toMatchObject({ run: { id: "mid" }, attempts: [{ status: { kind: "finished" }, entries: [{ text: "earlier" }] }] })
    expect(read.mock.calls).toEqual([["new"], ["mid"]])
  })

  it("is undefined when the node ran in none of them", async () => {
    expect(await newestNodeRun(runs, "a", async () => ran("b", "-"))).toBeUndefined()
  })
})
