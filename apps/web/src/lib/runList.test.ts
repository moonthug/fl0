import { describe, expect, it } from "vitest"
import { activeFamilies, buildFamilies, flatten, flowsOf, groupRuns, roundOf, mergeRuns, roundName, runDurationMs, shortId, subflowsOf, timeAgo, toneOf } from "./runList.ts"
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

    expect(groups.active.map(f => f.run.id)).toEqual(["d", "b"])
    expect(groups.ended.map(f => f.run.id)).toEqual(["c", "e", "a", "f"])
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

describe("families", () => {
  const child = (id: string, parent: string, status: string, startedAt: string, visit?: number) =>
    run(id, status, startedAt, { flowId: "sub", parent: { runId: parent, nodeId: "n", ...(visit !== undefined && { visit }) } })
  const family = [
    run("p", "running", "2026-12-17T09:00:00Z"),
    child("c2", "p", "succeeded", "2026-12-17T09:20:00Z"),
    child("c1", "p", "succeeded", "2026-12-17T09:10:00Z"),
    child("c3", "p", "running", "2026-12-17T09:30:00Z", 1),
  ]
  const ids = (fs: { run: RunSummary }[]) => fs.map(f => f.run.id)

  it("groups children under their parent, oldest first", () => {
    const roots = buildFamilies(family)

    expect(ids(roots)).toEqual(["p"])
    expect(ids(roots[0]!.children)).toEqual(["c1", "c2", "c3"])
  })

  it("counts a family as in progress while any member is running or waiting", () => {
    const ended = family.map(r => (r.id === "c3" ? r : { ...r, status: "succeeded" }))
    expect(ids(groupRuns(ended).active)).toEqual(["p"])
    const waiting = family.map(r => (r.id === "c1" ? { ...r, status: "waiting" } : { ...r, status: "succeeded" }))
    expect(ids(groupRuns(waiting).active)).toEqual(["p"])
    expect(ids(groupRuns(family.map(r => ({ ...r, status: "failed" }))).ended)).toEqual(["p"])
  })

  it("counts families, not child Runs, as in progress", () => {
    const runs = [...family, run("q", "waiting", "2026-12-17T09:40:00Z"), child("q1", "q", "running", "2026-12-17T09:41:00Z")]

    expect(groupRuns(runs).active).toHaveLength(2)
    expect(activeFamilies(runs)).toBe(2)
  })

  it("keeps a child listed on its own when its parent isn't loaded or is filtered out", () => {
    const alone = buildFamilies([child("c", "gone", "running", "2026-12-17T09:00:00Z")])
    expect(alone.map(f => [f.run.id, f.orphan])).toEqual([["c", true]])

    const filtered = buildFamilies(family, r => r.flowId === "sub")
    expect(filtered.map(f => [f.run.id, f.orphan])).toEqual([["c3", true], ["c2", true], ["c1", true]])
  })

  it("keeps a filtered-out parent's children with it when the parent is shown", () => {
    expect(ids(buildFamilies(family, r => r.flowId === "f"))).toEqual(["p"])
  })

  it("nests a child's own children again, capped at two levels deep", () => {
    const deep = [
      run("p", "running", "2026-12-17T09:00:00Z"),
      child("a", "p", "running", "2026-12-17T09:01:00Z"),
      child("b", "a", "running", "2026-12-17T09:02:00Z"),
      child("c", "b", "running", "2026-12-17T09:03:00Z"),
    ]
    const [root] = buildFamilies(deep)

    expect(flatten(root!).map(f => [f.run.id, f.depth])).toEqual([["a", 1], ["b", 2], ["c", 2]])
  })

  it("numbers later visits of a subflow Node as rounds, counted from 1", () => {
    expect(roundOf(child("c", "p", "running", "2026-12-17T09:00:00Z", 1))).toBe(2)
    expect(roundOf(child("c", "p", "running", "2026-12-17T09:00:00Z", 0))).toBeUndefined()
    expect(roundOf(run("p", "running", "2026-12-17T09:00:00Z"))).toBeUndefined()
  })
})

describe("subflows", () => {
  const of = (id: string, parent: string, nodeId: string, minute: number, more: Partial<RunSummary> = {}, at: { index?: number; visit?: number } = {}): RunSummary =>
    ({ id, flowId: "sub", flowVersion: 1, status: "succeeded", startedAt: `2026-12-17T09:${minute}:00Z`, parent: { runId: parent, nodeId, ...at }, ...more })
  const [root] = buildFamilies([
    { id: "p", flowId: "f", flowVersion: 1, status: "running", startedAt: "2026-12-17T09:00:00Z" },
    of("b1", "p", "build", 10), of("r1", "p", "review", 11), of("b2", "p", "build", 12, {}, { visit: 1 }), of("deep", "b2", "inner", 13),
  ])

  it("gives each subflow Node its own rounds, though two Nodes run the same Flow", () => {
    expect(subflowsOf(root!).map(s => [s.key, s.rounds.map(r => r.run.id)])).toEqual([["p/build/sub", ["b1", "b2"]], ["p/review/sub", ["r1"]]])
  })

  it("names a round by its visit, or by its item where the Node runs a list", () => {
    expect(roundName(of("a", "p", "n", 10), false)).toBe("Round 1")
    expect(roundName(of("a", "p", "n", 10, {}, { index: 2 }), true)).toBe("Item 3")
    expect(roundName(of("a", "p", "n", 10, {}, { index: 2, visit: 1 }), true)).toBe("Item 3, round 2")
  })

  it("tells a Run that succeeded by asking for changes from one that is happy", () => {
    expect(toneOf(of("a", "p", "n", 10, { outcome: "changes asked" }))).toBe("again")
    expect(toneOf(of("a", "p", "n", 10, { outcome: "no changes needed" }))).toBe("good")
    expect(toneOf(of("a", "p", "n", 10, { status: "stuck" }))).toBe("idle")
  })
})
