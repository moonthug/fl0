import { FlowVersions, openDb } from "@fl0/db"
import { diffFlows, Flow } from "@fl0/graph"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { bugFix } from "./bug-fix.fixture.ts"
import { formatFlowDiff, resolveSide, shortHash, type Side } from "./flow-diff.ts"
import { FlowFolder } from "./flows.ts"

const side = (flow: Flow): Side => ({ label: `v${flow.version} (${shortHash(flow)})`, flow })

describe("formatFlowDiff", () => {
  const [a, b] = [bugFix(17), bugFix(18)]
  const diff = diffFlows(a, b)

  it("summarises what changed, Node by Node", () => {
    expect(formatFlowDiff("bug-fix", side(a), side(b), diff, {})).toEqual([
      `bug-fix v17 (${shortHash(a)}) → v18 (${shortHash(b)})`,
      `Nodes   + give-up       end  failed "review loop exhausted"`,
      "        ~ review        agent",
      "            budgetUsd     3 → 4",
      "            prompt        +6 −2 lines",
      "Edges   + approved? no → give-up",
      "        − approved? no → review",
      "Policy  budgetUsd     20 → 25",
      "Layout  4 Nodes moved (--layout to list)",
    ])
  })

  it("prints each text field's hunks as a unified diff with --prompts", () => {
    const lines = formatFlowDiff("bug-fix", side(a), side(b), diff, { prompts: true })
    const at = lines.indexOf("            prompt        +6 −2 lines")

    expect(lines.slice(at + 1, at + 4)).toEqual([
      "              @@ -1,4 +1,8 @@",
      "               Review the fix for {{trigger.issue.key}}.",
      "              -Check the tests pass.",
    ])
    expect(lines).toContain("              +Look for regressions.")
  })

  it("lists the moved Nodes with --layout", () => {
    expect(formatFlowDiff("bug-fix", side(a), side(b), diff, { layout: true }).slice(-1)).toEqual(["Layout  moved start, review, approved, done"])
  })

  it("says so when only the layout differs", () => {
    const moved = { ...a, nodes: a.nodes.map(n => ({ ...n, x: n.x + 10 })) }

    expect(formatFlowDiff("bug-fix", side(a), side(moved), diffFlows(a, moved), {}).slice(1)).toEqual([
      "no changes",
      "Layout  4 Nodes moved (--layout to list)",
    ])
  })

  describe("notes", () => {
    const note = { id: "loop", x: 0, y: 0, width: 400, height: 200, text: "Reviews at most 3 times.\nA fourth rarely finds more." }
    const noted = (notes: Flow["notes"]) => ({ ...a, notes })

    it("lists a note added, removed or changed with its text hunks, rather than saying the versions are the same", () => {
      const before = noted([note, { ...note, id: "old", text: "Gone soon." }])
      const after = noted([{ ...note, text: "Reviews at most 5 times.\nA fourth rarely finds more.", color: "blue" }, { ...note, id: "new", text: "Why the budget is $25.\nMore detail." }])

      expect(formatFlowDiff("bug-fix", side(before), side(after), diffFlows(before, after), {}).slice(1)).toEqual([
        "Notes   + note new: Why the budget is $25.",
        "        − note old: Gone soon.",
        "        ~ note loop",
        "            color         none → \"blue\"",
        "            text          +1 −1 lines",
        "              @@ -1,2 +1,2 @@",
        "              -Reviews at most 3 times.",
        "              +Reviews at most 5 times.",
        "               A fourth rarely finds more.",
      ])
    })

    it("counts a note moved or resized under Layout, apart from Nodes", () => {
      const moved = noted([{ ...note, x: 50, width: 500 }])
      const lines = formatFlowDiff("bug-fix", side(noted([note])), side(moved), diffFlows(noted([note]), moved), {})

      expect(lines.slice(1)).toEqual(["no changes", "Layout  1 note moved (--layout to list)"])
    })
  })

  it("names a changed Edge and its fields", () => {
    const more = { ...a, edges: a.edges.map(e => (e.id === "no" ? { ...e, maxTraversals: 3 } : e)) }

    expect(formatFlowDiff("bug-fix", side(a), side(more), diffFlows(a, more), {}).slice(1)).toEqual([
      "Edges   ~ approved? no → review",
      "            maxTraversals none → 3",
    ])
  })
})

describe("resolveSide", () => {
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-diff-"))
    const versions = new FlowVersions(openDb(":memory:"))
    versions.see(bugFix(17), { source: "canvas" })
    writeFileSync(join(dir, "bug-fix.json"), JSON.stringify(bugFix(18)))

    return { dir, deps: { versions, folder: new FlowFolder(dir, () => []), cwd: dir } }
  }

  it("reads a version from the history", async () => {
    const { deps } = setup()

    expect(await resolveSide("17", "bug-fix", deps)).toEqual({ ok: true, side: side(bugFix(17)) })
  })

  it("reads a Flow file by path, and the Flow's current file when none is named", async () => {
    const { deps } = setup()

    expect(await resolveSide("bug-fix.json", "bug-fix", deps)).toEqual({ ok: true, side: { label: `bug-fix.json v18 (${shortHash(bugFix(18))})`, flow: bugFix(18) } })
    expect(await resolveSide(undefined, "bug-fix", deps)).toEqual({ ok: true, side: { label: `v18 (${shortHash(bugFix(18))}, its file)`, flow: bugFix(18) } })
  })

  it("refuses a version that isn't in the history, and one named by hash", async () => {
    const { deps } = setup()

    expect(await resolveSide("16", "bug-fix", deps)).toEqual({ ok: false, message: "bug-fix has no version 16" })
    expect(await resolveSide("17·0b9c1f", "bug-fix", deps)).toMatchObject({ ok: false })
    expect(await resolveSide(undefined, "other", deps)).toEqual({ ok: false, message: "no Flow other in the folder" })
    expect(await resolveSide("missing.json", "bug-fix", deps)).toMatchObject({ ok: false, message: expect.stringMatching(/^missing\.json is not a Flow: ENOENT/) })
  })

  it("reads a Flow file that parses but doesn't validate, such as one with an unbounded loop", async () => {
    const { dir, deps } = setup()
    writeFileSync(join(dir, "old.json"), JSON.stringify(bugFix(17)))

    expect(await resolveSide("old.json", "bug-fix", deps)).toMatchObject({ ok: true, side: { flow: bugFix(17) } })
  })

  it("hashes a Flow by its content, whatever its key order", () => {
    const flow = bugFix(17)
    const reordered = Object.fromEntries(Object.entries(flow).reverse()) as Flow

    expect(shortHash(flow)).toMatch(/^[0-9a-f]{6}$/)
    expect(shortHash(reordered)).toBe(shortHash(flow))
    expect(shortHash(bugFix(18))).not.toBe(shortHash(flow))
  })
})
