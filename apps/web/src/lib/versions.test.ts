import { describe, expect, it } from "vitest"
import { diffFlows, type Flow } from "@fl0/graph"
import type { VersionSummary } from "./api.ts"
import { bugFix, bugFixNext } from "./versions.fixtures.ts"
import { collapse, compareView, defaultPair, ordered, diffStates, sideStates, summary, versionRows } from "./versions.ts"

const row = (version: number, hash: string, rest: Partial<VersionSummary> = {}): VersionSummary => ({
  version, hash, savedAt: "2026-12-20T10:00:00.000Z", source: "canvas", by: null, note: null, parentId: null, parentVersion: version - 1 || null, parentHash: null, runs: 0, ...rest,
})

describe("versionRows", () => {
  it("labels a version with two graphs by hash, and points a graph seen before at its earliest version", () => {
    const rows = versionRows([row(16, "aaa"), row(15, "bbb"), row(15, "ccc"), row(14, "aaa")])

    expect(rows.map(r => [r.label, r.twoGraphs, r.equals])).toEqual([
      ["v16", false, 14],
      ["v15·bbb", true, undefined],
      ["v15·ccc", true, undefined],
      ["v14", false, undefined],
    ])
  })

  it("keeps one row for a version and hash recorded twice, and no warning for it", () => {
    const rows = versionRows([row(2, "aaa"), row(1, "bbb"), row(1, "bbb")])

    expect(rows.map(r => [r.label, r.twoGraphs])).toEqual([["v2", false], ["v1", false]])
  })
})

describe("collapse", () => {
  it("folds all but the newest five versions into one row", () => {
    const rows = versionRows([7, 6, 5, 4, 3, 2, 1].map(v => row(v, `h${v}`)))
    const { shown, earlier } = collapse(rows, 5)

    expect(shown.map(r => r.version)).toEqual([7, 6, 5, 4, 3])
    expect(earlier.map(r => r.version)).toEqual([2, 1])
  })

  it("counts both graphs of a version as one version", () => {
    const rows = versionRows([row(3, "a"), row(2, "b"), row(2, "c"), row(1, "d")])

    expect(collapse(rows, 2).shown.map(r => r.label)).toEqual(["v3", "v2·b", "v2·c"])
  })
})

describe("defaultPair", () => {
  it("is the newest version and the parent it was saved from", () => {
    const rows = versionRows([row(18, "a", { parentVersion: 17, parentHash: "c" }), row(17, "b"), row(17, "c"), row(16, "d")])

    expect(defaultPair(rows)).toEqual({ before: { version: 17, hash: "c" }, after: { version: 18, hash: "a" } })
  })

  it("falls back to the version below when the newest names no parent", () => {
    expect(defaultPair(versionRows([row(2, "a", { parentVersion: null }), row(1, "b")]))).toEqual({ before: { version: 1, hash: "b" }, after: { version: 2, hash: "a" } })
  })

  it("compares the two graphs of the only version, the later saved as the newer", () => {
    expect(defaultPair(versionRows([row(1, "a", { parentVersion: null }), row(1, "b", { parentVersion: null })]))).toEqual({ before: { version: 1, hash: "a" }, after: { version: 1, hash: "b" } })
  })

  it("takes the last saved of the newest version's graphs, as the server lists each version's oldest first", () => {
    const rows = versionRows([row(18, "a", { parentVersion: 17, parentHash: "b" }), row(18, "d", { parentVersion: 17, parentHash: "c" }), row(17, "b"), row(17, "c")])

    expect(defaultPair(rows)).toEqual({ before: { version: 17, hash: "c" }, after: { version: 18, hash: "d" } })
  })

  it("never picks a graph that didn't parse beside another of its version, as no hash can ask for it", () => {
    const rows = versionRows([row(2, null as unknown as string), row(2, "b"), row(1, "c")])

    expect(rows.map(r => r.comparable)).toEqual([false, true, true])
    expect(defaultPair(rows)).toEqual({ before: { version: 1, hash: "c" }, after: { version: 2, hash: "b" } })
    expect(versionRows([row(3, null as unknown as string)])[0]!.comparable).toBe(true)
  })

  it("has nothing to compare with one version", () => {
    expect(defaultPair(versionRows([row(1, "a")]))).toBeUndefined()
  })
})

describe("ordered", () => {
  it("puts the older version first, whichever picker chose it", () => {
    const v = (version: number, hash: string) => ({ version, hash })

    expect(ordered({ before: v(18, "a"), after: v(16, "b") })).toEqual({ before: v(16, "b"), after: v(18, "a") })
    expect(ordered({ before: v(16, "b"), after: v(18, "a") })).toEqual({ before: v(16, "b"), after: v(18, "a") })
    expect(ordered({ before: v(15, "b"), after: v(15, "c") })).toEqual({ before: v(15, "b"), after: v(15, "c") })
  })
})

describe("diffStates", () => {
  const diff = diffFlows(bugFix(), bugFixNext())

  it("marks each Node and Edge added, changed or removed", () => {
    const states = diffStates(diff, false)

    expect(states.nodes).toEqual({ "give-up": "added", review: "changed", lint: "removed" })
    expect(Object.values(states.edges).sort()).toEqual(["added", "added", "removed", "removed"])
  })

  it("marks nothing for an id that is also an Object property, such as constructor", () => {
    const states = diffStates(diff, true, bugFixNext())
    const sides = sideStates(diff, true, bugFix(), bugFixNext())

    for (const s of [states, sides.left, sides.right]) {
      expect(s.nodes["constructor"]).toBeUndefined()
      expect(s.edges["toString"]).toBeUndefined()
    }
  })

  it("marks a moved Node only with layout changes shown", () => {
    const moved = diffFlows(bugFix(), bugFix({ nodes: bugFix().nodes.map(n => (n.id === "lint" ? { ...n, x: 320 } : n)) }))

    expect(diffStates(moved, false).nodes).toEqual({})
    expect(diffStates(moved, true).nodes).toEqual({ lint: "changed" })
  })

  it("marks no Node for a note moved or resized, on either side", () => {
    const note = { id: "why", x: 0, y: 0, width: 300, height: 200, text: "Why." }
    const [before, after] = [bugFix({ notes: [note] }), bugFix({ notes: [{ ...note, x: 80, height: 260 }] })]
    const diff = diffFlows(before, after)

    expect(diff.layout.moved).toEqual(["note:why"])
    expect(diffStates(diff, true, after).nodes).toEqual({})
    expect(sideStates(diff, true, before, after)).toEqual({ left: { nodes: {}, edges: {} }, right: { nodes: {}, edges: {} } })
  })
})

describe("summary", () => {
  it("counts Nodes, Edges, prompt lines and policy changes", () => {
    const s = summary(diffFlows(bugFix(), bugFixNext()))

    expect(s.nodes).toEqual({ added: 1, removed: 1, changed: 1 })
    expect(s.edges).toEqual({ added: 2, removed: 2 })
    expect(s.prompts).toEqual({ changed: 1, added: 2, removed: 1 })
    const budget = bugFix().policy.budgetUsd
    expect(s.policy).toEqual([{ path: "budgetUsd", before: budget, after: budget + 1 }])
  })

  it("counts notes added, removed and changed, and the notes moved apart from the Nodes", () => {
    const note = (id: string, text = "Why.") => ({ id, x: 0, y: 0, width: 300, height: 200, text })
    const s = summary(diffFlows(bugFix({ notes: [note("keep"), note("gone"), note("moves")] }), bugFix({ notes: [note("keep", "Why not."), { ...note("moves"), x: 40 }, note("new")] })))

    expect(s.notes).toEqual({ added: 1, removed: 1, changed: 1, moved: 1 })
    expect(summary(diffFlows(bugFix(), bugFix())).notes).toEqual({ added: 0, removed: 0, changed: 0, moved: 0 })
  })

  it("lists a long policy text, such as a guard, with the lines it gained and lost", () => {
    const guard = (word: string) => bugFix({ policy: { ...bugFix().policy, guard: [`^(?!.*(${word}|alpha|bravo|charlie|delta|echo|foxtrot|golf|hotel|india|juliet|kilo|lima)).*$`] } })
    const s = summary(diffFlows(guard("deploy"), guard("release")))

    expect(s.policy).toEqual([{ path: expect.stringMatching(/^guard/), added: 1, removed: 1 }])
  })

  it("counts a short one-line prompt change as one line out and one in", () => {
    const short = (prompt: string) => bugFix({ nodes: bugFix().nodes.map(n => (n.id === "triage" ? { ...n, prompt } : n)) as Flow["nodes"] })

    expect(summary(diffFlows(short("Go."), short("Stop."))).prompts).toEqual({ changed: 1, added: 1, removed: 1 })
  })

  it("counts only the side that is there when a prompt is introduced or cleared", () => {
    const short = (prompt: string) => bugFix({ nodes: bugFix().nodes.map(n => (n.id === "triage" ? { ...n, prompt } : n)) as Flow["nodes"] })

    expect(summary(diffFlows(short(""), short("Go."))).prompts).toEqual({ changed: 1, added: 1, removed: 0 })
    expect(summary(diffFlows(short("Go."), short(""))).prompts).toEqual({ changed: 1, added: 0, removed: 1 })
  })
})

describe("compareView", () => {
  it("draws the newer Flow with removed Nodes and Edges at their old place", () => {
    const view = compareView(diffFlows(bugFix(), bugFixNext()), bugFixNext())

    expect(view.nodes.map(n => n.id)).toEqual(["triage", "review", "give-up", "lint"])
    expect(view.nodes.find(n => n.id === "lint")).toMatchObject({ x: 300, y: 0 })
    expect(view.edges.map(e => e.id)).toEqual(["triage-review", "review-give-up", "triage-lint", "lint-review"])
  })

  it("draws a removed repeat of an Edge that is still there once, as the summary counts it", () => {
    const before = bugFix({ edges: [...bugFix().edges, { id: "triage-lint-again", from: { node: "triage", port: "out" }, to: { node: "lint", port: "in" } }] })
    const diff = diffFlows(before, bugFix())
    const view = compareView(diff, bugFix())

    expect(summary(diff).edges).toEqual({ added: 0, removed: 1 })
    expect(view.edges.map(e => e.id)).toEqual(["triage-lint", "lint-review", "triage-lint-again"])
    expect(diffStates(diff, false, bugFix()).edges).toEqual({ "triage-lint-again": "removed" })
  })
})

describe("sideStates", () => {
  // newEdge names an Edge `${from}-${to}`, so moving it to another port keeps its id.
  const before = bugFix({
    nodes: [...bugFix().nodes, { id: "approved", type: "decision", label: "Approved?", mode: "expr", expr: "true", x: 900, y: 0 } as Flow["nodes"][number]],
    edges: [...bugFix().edges, { id: "approved-triage", from: { node: "approved", port: "yes" }, to: { node: "triage", port: "in" } }],
  })
  const after = { ...before, edges: before.edges.map(e => (e.id === "approved-triage" ? { ...e, from: { ...e.from, port: "no" } } : e)) }

  it("marks an Edge moved to another port removed on the older canvas and added on the newer, by each one's own id", () => {
    const { left, right } = sideStates(diffFlows(before, after), false, before, after)

    expect(left.edges).toEqual({ "approved-triage": "removed" })
    expect(right.edges).toEqual({ "approved-triage": "added" })
  })

  it("keeps removed things off the newer canvas and added things off the older", () => {
    const { left, right } = sideStates(diffFlows(bugFix(), bugFixNext()), false, bugFix(), bugFixNext())

    expect(left.nodes).toEqual({ review: "changed", lint: "removed" })
    expect(right.nodes).toEqual({ review: "changed", "give-up": "added" })
    expect(Object.values(left.edges)).toEqual(["removed", "removed"])
    expect(Object.values(right.edges)).toEqual(["added", "added"])
  })
})
