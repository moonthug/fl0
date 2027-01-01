import { describe, expect, it } from "vitest"
import { validateFlow, type Flow, type Issue } from "@fl0/graph"
import { emptyFlow } from "./draft.ts"
import { issueTargets, markedIssues } from "./issues.ts"

const flow = (): Flow => ({
  ...emptyFlow(),
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
    { id: "write", type: "agent", label: "Write", prompt: "Go", output: { type: "object" }, x: 300, y: 0 },
    { id: "check", type: "gate", label: "Check", cmd: ["true"], x: 600, y: 0 },
    { id: "done", type: "script", label: "Done", cmd: ["true"], x: 900, y: 0 },
    { id: "end", type: "end", label: "End", x: 1200, y: 0 },
  ],
  edges: [
    { id: "start-write", from: { node: "start", port: "out" }, to: { node: "write", port: "in" } },
    { id: "write-check", from: { node: "write", port: "out" }, to: { node: "check", port: "in" } },
    { id: "check-fail", from: { node: "check", port: "pass" }, to: { node: "write", port: "in" }, when: "output.exitCode != 0", maxTraversals: 3 },
    { id: "check-pass", from: { node: "check", port: "pass" }, to: { node: "done", port: "in" }, when: "output.exitCode = 0" },
    { id: "done-end", from: { node: "done", port: "out" }, to: { node: "end", port: "in" } },
  ],
} as Flow)

// The same Flow with its End's edge gone, so `done` leads nowhere.
const deadEnded = (): Flow => ({ ...flow(), edges: flow().edges.filter(e => e.id !== "done-end") })

const targets = (f: Flow) => {
  const result = validateFlow(f)

  return issueTargets(f, result.ok ? [] : result.issues)
}

describe("issueTargets", () => {
  it("marks nothing on a valid Flow", () => {
    expect(targets(flow())).toEqual({ nodes: new Set(), edges: new Set() })
  })

  it("marks the edges of an unbounded loop, and nothing downstream", () => {
    const f = flow()
    delete f.edges.find(e => e.id === "check-fail")!.maxTraversals

    expect(targets(f)).toEqual({ nodes: new Set(), edges: new Set(["write-check", "check-fail"]) })
  })

  it("marks the node with a broken template", () => {
    const f = flow()
    const write = f.nodes.find(n => n.id === "write")!
    if (write.type === "agent") write.prompt = "Use {{nodes.nope.x}}"

    expect(targets(f)).toEqual({ nodes: new Set(["write"]), edges: new Set() })
  })

  it("marks the edge with a bad condition", () => {
    const f = flow()
    f.edges.find(e => e.id === "check-pass")!.when = "output.exitCode = ("

    expect(targets(f)).toEqual({ nodes: new Set(), edges: new Set(["check-pass"]) })
  })

  it("resolves an array index from a parse error to the id at that index", () => {
    const issues: Issue[] = [{ path: "nodes.2.type", message: "bad" }, { path: "edges.1.from", message: "bad" }]

    expect(issueTargets(flow(), issues)).toEqual({ nodes: new Set(["check"]), edges: new Set(["write-check"]) })
  })

  it("marks the edge at a parse error's index, even when another edge's id looks like that index", () => {
    const f = { ...flow(), edges: [{ id: "1", from: { node: "start", port: "out" }, to: { node: "write", port: "in" } }, { id: "second", from: { node: "write", port: "out" }, to: { node: "check", port: "in" }, maxTraversals: 0 }] } as Flow
    const issues: Issue[] = [{ path: "edges.1.maxTraversals", message: "bad" }]

    expect(issueTargets(f, issues)).toEqual({ nodes: new Set(), edges: new Set(["second"]) })
  })

  it("marks the node at a parse error's index, even when another node's id looks like that index", () => {
    const f = { ...flow(), nodes: flow().nodes.map((n, i) => (i === 0 ? { ...n, id: "3" } : n)) } as Flow
    const issues: Issue[] = [{ path: "nodes.3.type", message: "bad" }]

    expect(issueTargets(f, issues)).toEqual({ nodes: new Set(["done"]), edges: new Set() })
  })

  it("marks nothing for an index past the end", () => {
    const issues: Issue[] = [{ path: "edges.99.from", message: "bad" }, { path: "nodes.99.type", message: "bad" }]

    expect(issueTargets(flow(), issues)).toEqual({ nodes: new Set(), edges: new Set() })
  })

  it("marks the edge a real parse error names by its index", () => {
    const f = flow()
    f.edges[2]!.maxTraversals = 0
    const result = validateFlow(f)

    expect(result.ok ? [] : result.issues.map(i => i.path)).toContain("edges.2.maxTraversals")
    expect(targets(f).edges).toEqual(new Set(["check-fail"]))
  })

  it("marks nothing for a Flow-level issue", () => {
    const issues: Issue[] = [{ path: "workspace.branch", message: "bad" }, { path: "nodes", message: "bad" }]

    expect(issueTargets(flow(), issues)).toEqual({ nodes: new Set(), edges: new Set() })
  })
})

describe("markedIssues", () => {
  it("marks a dead end as the error it is", () => {
    const f = deadEnded()
    const validation = validateFlow(f)

    expect(validation.ok).toBe(false)
    expect(markedIssues(validation)).toContainEqual({ path: "nodes.done", message: "done has nowhere to go; add an End" })
    expect(issueTargets(f, markedIssues(validation)).nodes).toEqual(new Set(["done"]))
  })

  it("marks dead ends alongside a Flow's other errors", () => {
    const f = { ...deadEnded(), edges: deadEnded().edges.filter(e => e.id !== "check-pass") }
    f.nodes = [...f.nodes, { id: "bad", type: "gate", label: "Bad", cmd: ["true"], timeoutSec: 60, join: "any", x: 0, y: 0 }]
    f.edges = [...f.edges, { id: "to-nowhere", from: { node: "bad", port: "pass" }, to: { node: "nowhere", port: "in" } }]
    const validation = validateFlow(f)

    expect(validation.ok).toBe(false)
    expect(issueTargets(f, markedIssues(validation)).nodes).toEqual(new Set(["done"]))
    expect(issueTargets(f, markedIssues(validation)).edges).toEqual(new Set(["to-nowhere"]))
  })

  it("marks nothing on a valid Flow", () => {
    expect(markedIssues(validateFlow(flow()))).toEqual([])
  })
})
