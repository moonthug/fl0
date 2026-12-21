import { describe, expect, it } from "vitest"
import { flowsOf, groupRuns, mergeRuns, runDurationMs, shortId, timeAgo } from "./runList.ts"
import type { RunSummary } from "./runLog.ts"

const run = (id: string, status: string, startedAt: string, more: Partial<RunSummary> = {}): RunSummary => ({ id, flowId: "f", flowVersion: 1, status, startedAt, ...more })

const NOW = Date.parse("2026-12-17T10:00:00Z")

describe("groupRuns", () => {
  it("puts running and waiting Runs in active and the rest in ended, each newest first", () => {
    const groups = groupRuns([
      run("a", "succeeded", "2026-12-17T08:00:00Z"),
      run("b", "running", "2026-12-17T08:30:00Z"),
      run("c", "stuck", "2026-12-17T09:30:00Z"),
      run("d", "waiting", "2026-12-17T09:00:00Z"),
      run("e", "failed", "2026-12-17T09:10:00Z"),
      run("f", "stopped", "2026-12-17T07:00:00Z"),
    ])

    expect(groups.active.map(r => r.id)).toEqual(["d", "b"])
    expect(groups.ended.map(r => r.id)).toEqual(["c", "e", "a", "f"])
  })

  it("leaves the list it was given in its order", () => {
    const runs = [run("a", "running", "2026-12-17T08:00:00Z"), run("b", "running", "2026-12-17T09:00:00Z")]
    groupRuns(runs)

    expect(runs.map(r => r.id)).toEqual(["a", "b"])
  })
})

describe("runDurationMs", () => {
  it("is the time from start to finish for an ended Run", () => {
    expect(runDurationMs(run("a", "succeeded", "2026-12-17T09:00:00Z", { finishedAt: "2026-12-17T09:02:05Z" }), NOW)).toBe(125_000)
  })

  it("counts up to now for a Run in progress", () => {
    expect(runDurationMs(run("a", "running", "2026-12-17T09:59:00Z"), NOW)).toBe(60_000)
  })

  it("is unknown for an ended Run with no end recorded", () => {
    expect(runDurationMs(run("a", "stuck", "2026-12-17T09:00:00Z"), NOW)).toBeUndefined()
  })
})

describe("timeAgo", () => {
  it.each([
    ["2026-12-17T09:59:58Z", "now"],
    ["2026-12-17T09:59:30Z", "30s ago"],
    ["2026-12-17T09:57:00Z", "3m ago"],
    ["2026-12-17T08:00:00Z", "2h ago"],
    ["2026-12-14T10:00:00Z", "3d ago"],
    // A clock a little behind the server's must not read as a negative time.
    ["2026-12-17T10:00:02Z", "now"],
  ])("%s reads %s", (at, text) => {
    expect(timeAgo(at, NOW)).toBe(text)
  })
})

describe("shortId", () => {
  it("keeps the first eight characters", () => {
    expect(shortId("0123456789abcdef")).toBe("01234567")
  })
})

describe("flowsOf", () => {
  it("lists each Flow with Runs once, by name, with the id standing in for a Flow not listed", () => {
    const runs = [run("a", "running", "", { flowId: "z" }), run("b", "running", "", { flowId: "gone" }), run("c", "running", "", { flowId: "z" })]

    expect(flowsOf(runs, { z: "Alpha", other: "Unused" })).toEqual([{ id: "z", name: "Alpha" }, { id: "gone", name: "gone" }])
  })
})

describe("mergeRuns", () => {
  const prev = [run("a", "running", "2026-12-17T09:00:00Z"), run("b", "succeeded", "2026-12-17T08:00:00Z")]

  it("answers the list it had when nothing changed", () => {
    expect(mergeRuns(prev, prev.map(r => ({ ...r })))).toBe(prev)
  })

  it("keeps an unchanged Run's object and takes the changed one", () => {
    const next = [{ ...prev[0]!, status: "failed", finishedAt: "2026-12-17T09:05:00Z" }, { ...prev[1]! }]
    const merged = mergeRuns(prev, next)

    expect(merged).not.toBe(prev)
    expect(merged[0]).toBe(next[0])
    expect(merged[1]).toBe(prev[1])
  })

  it("takes a Run whose spend or limit changed while its status stayed the same", () => {
    expect(mergeRuns(prev, [{ ...prev[0]!, spentUsd: 3 }, { ...prev[1]! }])[0]?.spentUsd).toBe(3)
    expect(mergeRuns(prev, [{ ...prev[0]!, budgetUsd: 25 }, { ...prev[1]! }])[0]?.budgetUsd).toBe(25)
    expect(mergeRuns(prev, [{ ...prev[0]!, flowBudgetUsd: 13 }, { ...prev[1]! }])[0]?.flowBudgetUsd).toBe(13)
  })

  it("takes a Run whose reason is new", () => {
    const next = [{ ...prev[0]! }, { ...prev[1]!, reason: "stopped by alice" }]

    expect(mergeRuns(prev, next)[1]).toBe(next[1])
  })

  it("puts a new Run in its place, newest first, keeping the Runs the change doesn't name", () => {
    const fresh = run("c", "running", "2026-12-17T08:30:00Z")

    expect(mergeRuns(prev, [fresh]).map(r => r.id)).toEqual(["a", "c", "b"])
  })

  it("holds each Run once, however often a poll repeats it", () => {
    const fresh = run("c", "running", "2026-12-17T09:30:00Z")
    const once = mergeRuns(prev, [fresh])

    expect(mergeRuns(once, [{ ...fresh }, { ...prev[1]! }])).toBe(once)
    expect(mergeRuns(once, [{ ...fresh, status: "succeeded" }]).map(r => r.id)).toEqual(["c", "a", "b"])
  })
})
