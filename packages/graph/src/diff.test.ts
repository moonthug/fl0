import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { diffFlows, diffText, diffValue, edgeKey, keyedEdges, type FieldChange } from "./diff.ts"
import { Flow } from "./schema.ts"

const PROMPT = ["Review the change for {{trigger.issue.key}}.", "Check the tests.", "Check the docs.", "Say whether it is approved.", "Be brief."].join("\n")

// A generic bug-fix Flow: a review loop that a decision sends back until it approves.
function bugFix(): Flow {
  return Flow.parse({
    id: "bug-fix",
    name: "Bug fix",
    version: 17,
    policy: { budgetUsd: 20 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "review", type: "agent", label: "Review", prompt: PROMPT, output: {}, budgetUsd: 3, x: 200, y: 0 },
      { id: "approved", type: "decision", label: "approved?", mode: "expr", expr: "nodes.review.output.approved", x: 400, y: 0 },
      { id: "done", type: "end", label: "Done", x: 600, y: 0 },
    ],
    edges: [
      { id: "s-r", from: { node: "start", port: "out" }, to: { node: "review", port: "in" } },
      { id: "r-a", from: { node: "review", port: "out" }, to: { node: "approved", port: "in" } },
      { id: "yes", from: { node: "approved", port: "yes" }, to: { node: "done", port: "in" } },
      { id: "no", from: { node: "approved", port: "no" }, to: { node: "review", port: "in" }, maxTraversals: 3 },
    ],
  })
}

const edit = (flow: Flow, change: (f: Flow) => void): Flow => {
  const copy = structuredClone(flow)
  change(copy)

  return copy
}

const node = <T extends Flow["nodes"][number]["type"]>(flow: Flow, id: string, _type?: T) =>
  flow.nodes.find(n => n.id === id) as Extract<Flow["nodes"][number], { type: T }>

describe("diffFlows", () => {
  it("finds nothing between a Flow and itself", () => {
    const diff = diffFlows(bugFix(), bugFix())

    expect(diff.same).toBe(true)
    expect(diff.nodes).toEqual({ added: [], removed: [], changed: [] })
    expect(diff.edges).toEqual({ added: [], removed: [], changed: [] })
    expect(diff.layout.moved).toEqual([])
  })

  it("reports an added, a removed and a changed Node, matched by id", () => {
    const a = bugFix()
    const b = edit(a, f => {
      f.nodes = f.nodes.filter(n => n.id !== "done")
      f.nodes.push(Flow.parse({ ...a, nodes: [{ id: "give-up", type: "end", label: "Give up", outcome: "failed", reason: "review loop exhausted", x: 0, y: 0 }], edges: [] }).nodes[0]!)
      node(f, "review", "agent").budgetUsd = 4
    })
    const diff = diffFlows(a, b)

    expect(diff.nodes.added.map(n => n.id)).toEqual(["give-up"])
    expect(diff.nodes.removed.map(n => n.id)).toEqual(["done"])
    expect(diff.nodes.changed).toEqual([{ id: "review", fields: [{ path: "budgetUsd", kind: "value", before: 3, after: 4 }] }])
    expect(diff.same).toBe(false)
  })

  it("reports a changed Node type, and every field that came with it", () => {
    const a = bugFix()
    const b = edit(a, f => {
      f.nodes[3] = { id: "done", type: "script", label: "Done", cmd: ["true"], timeoutSec: 600, x: 600, y: 0, join: "any" }
    })
    const fields = diffFlows(a, b).nodes.changed[0]!.fields

    expect(fields[0]).toEqual({ path: "type", kind: "value", before: "end", after: "script" })
    expect(fields.map(f => f.path)).toEqual(expect.arrayContaining(["cmd", "outcome"]))
  })

  it("reports an added and a removed Edge, matched by source, Port and target", () => {
    const a = bugFix()
    const b = edit(a, f => {
      f.edges = f.edges.filter(e => e.id !== "no")
      f.edges.push({ id: "no", from: { node: "approved", port: "no" }, to: { node: "done", port: "in" } })
    })
    const diff = diffFlows(a, b)

    expect(diff.edges.added.map(e => edgeKey(e))).toEqual(["approved:no→done"])
    expect(diff.edges.removed.map(e => edgeKey(e))).toEqual(["approved:no→review"])
    expect(diff.edges.changed).toEqual([])
  })

  it("keys a repeat Edge with the same source, Port and target as `key#2`", () => {
    const a = edit(bugFix(), f => { f.edges.push({ ...f.edges[1]!, id: "again" }) })
    const keys = [...keyedEdges(a)].filter(([, e]) => e.id === a.edges[1]!.id || e.id === "again").map(([k, e]) => [k, e.id])

    expect(keys).toEqual([["review:out→approved", a.edges[1]!.id], ["review:out→approved#2", "again"]])
  })

  it("reports a changed Edge's fields", () => {
    const a = bugFix()
    const b = edit(a, f => { f.edges[3]!.maxTraversals = 5 })

    expect(diffFlows(a, b).edges.changed).toEqual([{ key: "approved:no→review", fields: [{ path: "maxTraversals", kind: "value", before: 3, after: 5 }] }])
  })

  it("reports a changed policy field, with its path inside the policy", () => {
    const a = bugFix()
    const b = edit(a, f => { f.policy.budgetUsd = 25; f.policy.guard = ["--force"] })

    expect(diffFlows(a, b).policy).toEqual([
      { path: "budgetUsd", kind: "value", before: 20, after: 25 },
      { path: "guard[0]", kind: "value", before: undefined, after: "--force" },
    ])
  })

  it("reports a changed workspace", () => {
    const a = bugFix()
    const b = edit(a, f => { f.workspace = { type: "worktree", branch: "run/{{run.id}}" } })

    expect(diffFlows(a, b).workspace).toEqual([
      { path: "type", kind: "value", before: "shared", after: "worktree" },
      { path: "branch", kind: "value", before: undefined, after: "run/{{run.id}}" },
    ])
  })

  it("gives a prompt change as line hunks, each changed line with the word ranges that changed", () => {
    const a = bugFix()
    const b = edit(a, f => { node(f, "review", "agent").prompt = PROMPT.replace("Check the docs.", "Check the changelog.") })
    const [change] = diffFlows(a, b).nodes.changed[0]!.fields as Extract<FieldChange, { kind: "text" }>[]

    expect(change!.path).toBe("prompt")
    expect(change!.kind).toBe("text")
    expect(change!.hunks).toHaveLength(1)
    const hunk = change!.hunks[0]!
    expect(hunk).toMatchObject({ beforeStart: 1, beforeLines: 5, afterStart: 1, afterLines: 5 })
    expect(hunk.lines.map(l => l.op)).toEqual(["same", "same", "del", "add", "same", "same"])
    const del = hunk.lines[2]!
    const add = hunk.lines[3]!
    expect(del.text).toBe("Check the docs.")
    expect(del.changed!.map(r => del.text.slice(r.start, r.end))).toEqual(["docs."])
    expect(add.changed!.map(r => add.text.slice(r.start, r.end))).toEqual(["changelog."])
  })

  it("keeps hunks apart when the changes are more than six lines from each other", () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`)
    const a = edit(bugFix(), f => { node(f, "review", "agent").prompt = lines.join("\n") })
    const b = edit(a, f => { node(f, "review", "agent").prompt = lines.map((l, i) => (i === 1 ? "first" : i === 17 ? "second" : l)).join("\n") })
    const change = diffFlows(a, b).nodes.changed[0]!.fields[0] as Extract<FieldChange, { kind: "text" }>

    expect(change.hunks.map(h => [h.beforeStart, h.beforeLines, h.afterStart, h.afterLines])).toEqual([[1, 5, 1, 5], [15, 6, 15, 6]])
  })

  it("gives a short one-line string as a value change", () => {
    const a = bugFix()
    const b = edit(a, f => { node(f, "approved", "decision").expr = "nodes.review.output.ok" })

    expect(diffFlows(a, b).nodes.changed[0]!.fields).toEqual([
      { path: "expr", kind: "value", before: "nodes.review.output.approved", after: "nodes.review.output.ok" },
    ])
  })

  it("gives a short one-line prompt replacement as line hunks, not a value", () => {
    const a = edit(bugFix(), f => { node(f, "review", "agent").prompt = "Go." })
    const b = edit(a, f => { node(f, "review", "agent").prompt = "Stop." })
    const change = diffFlows(a, b).nodes.changed[0]!.fields[0]!

    expect(change.kind).toBe("text")
    expect(change.kind === "text" && change.hunks.flatMap(h => h.lines).map(l => [l.op, l.text])).toEqual([["del", "Go."], ["add", "Stop."]])
  })

  it("gives a script Node's cmd as one line of text, with the changed word marked", () => {
    const [change, ...rest] = diffValue(["pnpm", "lint"], ["pnpm", "test"], "cmd")
    const lines = change?.kind === "text" ? change.hunks.flatMap(h => h.lines) : []

    expect(rest).toEqual([])
    expect(lines.map(l => [l.op, l.text])).toEqual([["del", "pnpm lint"], ["add", "pnpm test"]])
    const add = lines[1]!
    expect(add.changed?.map(r => add.text.slice(r.start, r.end))).toEqual(["test"])
  })

  it("gives a prompt that comes from nothing as added lines only", () => {
    const change = diffValue(undefined, "Go.", "prompt")[0]!

    expect(change.kind === "text" && change.hunks.flatMap(h => h.lines).map(l => l.op)).toEqual(["add"])
    expect(diffText("Go.", "").flatMap(h => h.lines).map(l => l.op)).toEqual(["del"])
  })

  it("gives a move-only change as same, with the moved Nodes and bent Edges under layout", () => {
    const a = bugFix()
    const b = edit(a, f => {
      node(f, "review").x = 250
      node(f, "done").y = 80
      f.edges[3]!.points = [{ x: 300, y: 100 }]
    })
    const diff = diffFlows(a, b)

    expect(diff.same).toBe(true)
    expect(diff.nodes.changed).toEqual([])
    expect(diff.edges.changed).toEqual([])
    expect(diff.layout.moved).toEqual(["review", "done", "edge:approved:no→review"])
  })

  it("doesn't report a new version, name or format", () => {
    const a = bugFix()
    const b = edit(a, f => { f.version = 18; f.name = "Fix a bug"; f.format = (f.format ?? 1) + 1 })

    expect(diffFlows(a, b).same).toBe(true)
  })

  it("runs in the browser: diff.ts imports nothing from node:", () => {
    const source = readFileSync(new URL("./diff.ts", import.meta.url), "utf8")

    expect(source).not.toMatch(/from\s+["']node:/)
    expect(source).not.toMatch(/import\(\s*["']node:/)
  })

  describe("notes", () => {
    const note = { id: "n1", x: 0, y: 0, width: 300, height: 200, text: "Reviews the change.\nLoops at most 3 times." }
    const withNotes = (notes: Flow["notes"]) => ({ ...bugFix(), notes })

    it("lists a note added or removed, matched by id", () => {
      expect(diffFlows(bugFix(), withNotes([note])).notes).toEqual({ added: [note], removed: [], changed: [] })
      expect(diffFlows(withNotes([note]), bugFix()).notes).toEqual({ added: [], removed: [note], changed: [] })
    })

    it("gives a changed note's text as hunks and its colour as a value", () => {
      const diff = diffFlows(withNotes([note]), withNotes([{ ...note, text: "Reviews the change.\nLoops at most 5 times.", color: "blue" }]))

      expect(diff.notes.changed).toEqual([{ id: "n1", fields: [
        { path: "text", kind: "text", hunks: diffText(note.text, "Reviews the change.\nLoops at most 5 times.") },
        { path: "color", kind: "value", before: undefined, after: "blue" },
      ] }])
    })

    it("puts a note moved or resized in layout, not in changed", () => {
      const diff = diffFlows(withNotes([note]), withNotes([{ ...note, x: 40, height: 260 }]))

      expect(diff.notes.changed).toEqual([])
      expect(diff.layout.moved).toEqual(["note:n1"])
      expect(diff.notesSame).toBe(true)
    })

    it("leaves `same` true for a change to notes alone, and says so in notesSame", () => {
      const diff = diffFlows(bugFix(), withNotes([note]))

      expect(diff.same).toBe(true)
      expect(diff.notesSame).toBe(false)
      expect(diffFlows(bugFix(), bugFix()).notesSame).toBe(true)
    })
  })
})
