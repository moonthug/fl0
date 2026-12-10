import { describe, expect, it } from "vitest"
import { Node, NODE_TYPES, validateFlow, type Flow } from "@fl0/graph"
import {
  addNode, connect, emptyFlow, isDirty, markSaved, moveNode, newEdge, newNode, removeEdges, removeNodes,
  startDraft, uniqueId, updateEdge, updateFlow, updateNode,
} from "./draft.ts"

function twoNodes(): Flow {
  let flow = emptyFlow()
  flow = addNode(flow, newNode(flow, "trigger", 0, 0))
  flow = addNode(flow, newNode(flow, "agent", 200, 0))

  return connect(flow, newEdge(flow, "trigger", "agent"))
}

describe("newNode", () => {
  it.each(NODE_TYPES)("makes a %s that passes the schema", type => {
    const node = newNode(emptyFlow(), type, 10.4, 20.6)
    expect(Node.safeParse(node).success).toBe(true)
    expect(node).toMatchObject({ id: type, type, x: 10, y: 21 })
  })

  it("picks an id no node has", () => {
    const flow = twoNodes()
    expect(newNode(flow, "agent", 0, 0).id).toBe("agent-2")
  })
})

describe("uniqueId", () => {
  it("counts up from 2", () => {
    expect(uniqueId("a", [])).toBe("a")
    expect(uniqueId("a", ["a", "a-2"])).toBe("a-3")
  })
})

describe("a Flow built from empty", () => {
  it("validates once it has a trigger", () => {
    expect(validateFlow(emptyFlow()).ok).toBe(false)
    expect(validateFlow(twoNodes())).toMatchObject({ ok: true })
  })
})

describe("removeNodes", () => {
  it("drops the nodes and their edges", () => {
    const flow = removeNodes(twoNodes(), ["agent"])
    expect(flow.nodes.map(n => n.id)).toEqual(["trigger"])
    expect(flow.edges).toEqual([])
  })

  it("returns the same Flow when no id matches", () => {
    const flow = twoNodes()
    expect(removeNodes(flow, ["nope"])).toBe(flow)
  })
})

describe("connect", () => {
  it("ignores an edge that repeats an existing from → to", () => {
    const flow = twoNodes()
    expect(connect(flow, { id: "other", from: "trigger", to: "agent" })).toBe(flow)
  })

  it("replaces an edge with the same id", () => {
    const flow = connect(twoNodes(), { id: "trigger-agent", from: "trigger", to: "agent", label: "go" })
    expect(flow.edges).toEqual([{ id: "trigger-agent", from: "trigger", to: "agent", label: "go" }])
  })
})

describe("removeEdges", () => {
  it("drops only the named edges", () => {
    const flow = removeEdges(twoNodes(), ["trigger-agent"])
    expect(flow.edges).toEqual([])
    expect(flow.nodes).toHaveLength(2)
  })
})

describe("updateNode", () => {
  it("shallow-merges the patch", () => {
    const flow = updateNode(twoNodes(), "agent", { label: "Plan", model: "opus" })
    expect(flow.nodes[1]).toMatchObject({ label: "Plan", model: "opus", type: "agent" })
  })

  it("carries edges along when the id changes", () => {
    const flow = updateNode(twoNodes(), "agent", { id: "plan" })
    expect(flow.nodes.map(n => n.id)).toEqual(["trigger", "plan"])
    expect(flow.edges[0]).toMatchObject({ from: "trigger", to: "plan" })
  })
})

describe("updateEdge", () => {
  it("merges the patch into the edge", () => {
    const flow = updateEdge(twoNodes(), "trigger-agent", { maxTraversals: 3 })
    expect(flow.edges[0]).toMatchObject({ maxTraversals: 3 })
  })
})

describe("moveNode", () => {
  it("moves the node, and returns the same Flow when it is already there", () => {
    const flow = twoNodes()
    expect(moveNode(flow, "agent", 5, 6).nodes[1]).toMatchObject({ x: 5, y: 6 })
    expect(moveNode(flow, "agent", 200, 0)).toBe(flow)
  })
})

describe("dirty", () => {
  it("is set by an edit and cleared by markSaved", () => {
    const state = startDraft(twoNodes())
    expect(isDirty(state)).toBe(false)

    const edited = { ...state, flow: moveNode(state.flow, "agent", 1, 1) }
    expect(isDirty(edited)).toBe(true)

    const saved = markSaved(edited, { ...edited.flow, version: 1 })
    expect(isDirty(saved)).toBe(false)
    expect(saved.flow.version).toBe(1)
  })
})

describe("emptyFlow", () => {
  it("picks an id no saved Flow has", () => {
    expect(emptyFlow().id).toBe("new-flow")
    expect(emptyFlow(["new-flow", "demo"]).id).toBe("new-flow-2")
  })
})

describe("updateFlow", () => {
  it("changes the Flow's own fields and leaves its nodes alone", () => {
    const flow = twoNodes()
    const next = updateFlow(flow, { id: "ticket-to-pr", name: "Ticket to PR", policy: { budgetUsd: 2, guard: ["gh pr merge"], protect: ["flows/**"] } })
    expect(next).toMatchObject({ id: "ticket-to-pr", name: "Ticket to PR", policy: { budgetUsd: 2, guard: ["gh pr merge"], protect: ["flows/**"] } })
    expect(next.nodes).toBe(flow.nodes)
    expect(validateFlow(next).ok).toBe(true)
  })

  it("switches the workspace to a worktree", () => {
    const next = updateFlow(twoNodes(), { workspace: { type: "worktree", branch: "fl0/{{trigger.issue.key}}" } })
    expect(next.workspace).toEqual({ type: "worktree", branch: "fl0/{{trigger.issue.key}}" })
  })

  it("returns the same Flow when nothing changed, so the draft stays clean", () => {
    const flow = twoNodes()
    expect(updateFlow(flow, { name: flow.name, policy: { ...flow.policy } })).toBe(flow)
    const state = startDraft(flow)
    expect(isDirty({ ...state, flow: updateFlow(state.flow, { workspace: { type: "shared" } }) })).toBe(false)
  })
})
