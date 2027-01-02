import { describe, expect, it } from "vitest"
import { Node, NODE_TYPES, validateFlow as validateAsIs, type Flow } from "@fl0/graph"
import { ended } from "@fl0/graph/testing"
import {
  addNote, addNode, connect, moveNote, newNote, removeNotes, resizeNote, updateNote, edit, emptyFlow, endGroup, HISTORY_LIMIT, isDirty, markSaved, moveNode, newEdge, newNode, placeNodes, redo,
  discardRestore, openAsDraft, removeEdges, removeNodes, setEdgePoints, startDraft, undo, uniqueId, updateEdge, updateFlow, updateNode,
} from "./draft.ts"

// These drafts are about drawing, so each gets an End wherever a branch stops, as a saved Flow needs.
const validateFlow: typeof validateAsIs = (input, context) => validateAsIs(ended(input), context)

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

describe("a new Subflow", () => {
  it("is a Subflow with a manual trigger called Inputs and no outputs yet", () => {
    const flow = emptyFlow(["new-subflow"], "subflow")
    expect(flow).toMatchObject({ id: "new-subflow-2", name: "New Subflow", kind: "subflow", outputs: [] })
    expect(flow.nodes).toEqual([expect.objectContaining({ type: "trigger", source: "manual", label: "Inputs", inputs: [] })])
    expect(validateFlow(flow).ok).toBe(true)
  })

  it("leaves a new Flow without a kind", () => {
    expect(emptyFlow()).not.toHaveProperty("kind")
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
    expect(connect(flow, { id: "other", from: { node: "trigger", port: "out" }, to: { node: "agent", port: "in" } })).toBe(flow)
  })

  it("replaces an edge with the same id", () => {
    const flow = connect(twoNodes(), { id: "trigger-agent", from: { node: "trigger", port: "out" }, to: { node: "agent", port: "in" }, label: "go" })
    expect(flow.edges).toEqual([{ id: "trigger-agent", from: { node: "trigger", port: "out" }, to: { node: "agent", port: "in" }, label: "go" }])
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
    expect(flow.edges[0]).toMatchObject({ from: { node: "trigger" }, to: { node: "plan" } })
  })
})

describe("newEdge", () => {
  it("puts an edge from the run marker on the error port, the only one the run has", () => {
    expect(newEdge(twoNodes(), "run", "agent")).toEqual({ id: "run-agent", from: { node: "run", port: "error" }, to: { node: "agent", port: "in" } })
    expect(newEdge(twoNodes(), "trigger", "agent").from.port).toBe("out")
  })

  it.each([
    ["gate", "pass", "pass"], ["gate", "fail", "fail"], ["decision", "yes", "yes"], ["decision", "no", "no"], ["decision", "no-top", "no"],
    ["human", "answered", "answered"], ["human", "timeout", "timeout"], ["agent", "out", "out"],
  ] as const)("makes a %s edge drawn from %s leave on port %s", (type, handle, port) => {
    let flow = twoNodes()
    flow = addNode(flow, newNode(flow, type, 100, 100))
    const from = flow.nodes.at(-1)!.id
    const edge = newEdge(flow, from, "agent", handle)

    expect(edge).toMatchObject({ id: `${from}-agent`, from: { node: from, port: port }, to: { node: "agent", port: "in" } })
    expect(validateFlow(connect(flow, edge)).ok).toBe(true)
  })

  // The engine routes on the port alone; a `when` restating it would be a second test that a judge's output never passes.
  it.each([["gate", "pass"], ["gate", "fail"], ["decision", "yes"], ["decision", "no"], ["decision", "no-top"]] as const)("gives a %s edge drawn from %s its port as its label, and no when", (type, handle) => {
    let flow = twoNodes()
    flow = addNode(flow, newNode(flow, type, 100, 100))
    const from = flow.nodes.at(-1)!.id
    const edge = newEdge(flow, from, "agent", handle)

    expect(edge).toMatchObject({ label: edge.from.port })
    expect(edge).not.toHaveProperty("when")
    expect(edge).not.toHaveProperty("guessed")

    const check = validateFlow(connect(flow, edge))
    expect(check.ok && check.flow.edges.find(e => e.id === edge.id)).toMatchObject({ from: edge.from })
    expect(check.ok && check.flow.edges.find(e => e.id === edge.id)).not.toHaveProperty("when")
  })

  it.each([["human", "answered"], ["human", "timeout"], ["agent", "out"]] as const)("gives a %s edge drawn from %s no when", (type, handle) => {
    let flow = twoNodes()
    flow = addNode(flow, newNode(flow, type, 100, 100))
    const edge = newEdge(flow, flow.nodes.at(-1)!.id, "agent", handle)

    expect(edge).not.toHaveProperty("when")
    expect(edge).not.toHaveProperty("label")
  })

  it.each([["gate", "pass"], ["decision", "yes"], ["human", "answered"]] as const)("puts a %s edge with no handle on its default port %s", (type, port) => {
    let flow = twoNodes()
    flow = addNode(flow, newNode(flow, type, 100, 100))
    expect(newEdge(flow, flow.nodes.at(-1)!.id, "agent", null).from.port).toBe(port)
  })
})

describe("newEdge from a human node's timeout port", () => {
  it("makes a timeout edge, and an ordinary edge from its other port", () => {
    let flow = twoNodes()
    flow = addNode(flow, newNode(flow, "human", 100, 100))

    expect(newEdge(flow, "human", "agent", "timeout")).toEqual({ id: "human-agent", from: { node: "human", port: "timeout" }, to: { node: "agent", port: "in" } })
    expect(newEdge(flow, "human", "agent", null).from.port).toBe("answered")
    expect(validateFlow(connect(flow, newEdge(flow, "human", "agent", "timeout"))).ok).toBe(true)
  })
})

describe("updateEdge", () => {
  it("merges the patch into the edge", () => {
    const flow = updateEdge(twoNodes(), "trigger-agent", { maxTraversals: 3 })
    expect(flow.edges[0]).toMatchObject({ maxTraversals: 3 })
  })

  it("sets a field and back, leaving no key behind", () => {
    const limited = updateEdge(twoNodes(), "trigger-agent", { maxTraversals: 2 })
    expect(limited.edges[0]).toMatchObject({ maxTraversals: 2 })

    expect(updateEdge(limited, "trigger-agent", { maxTraversals: undefined }).edges[0]).not.toHaveProperty("maxTraversals")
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
    const next = updateFlow(flow, { id: "ticket-to-pr", name: "Ticket to PR", policy: { budgetUsd: 2, minNodeUsd: 1, maxAgents: 2, guard: ["gh pr merge"], protect: ["flows/**"] } })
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

describe("placeNodes", () => {
  it("writes the positions it is given and leaves other nodes where they are", () => {
    const flow = placeNodes(twoNodes(), new Map([["agent", { x: 300, y: 40 }]]))
    expect(flow.nodes.map(n => [n.id, n.x, n.y])).toEqual([["trigger", 0, 0], ["agent", 300, 40]])
  })

  it("returns the same Flow when every node is already in place", () => {
    const flow = twoNodes()
    expect(placeNodes(flow, new Map([["agent", { x: 200, y: 0 }]]))).toBe(flow)
  })
})

describe("history", () => {
  const rename = (label: string) => (f: Flow) => updateNode(f, "agent", { label })
  const moveTo = (x: number) => (f: Flow) => moveNode(f, "agent", x, 0)

  it("undoes and redoes each edit as its own step", () => {
    const start = startDraft(twoNodes())
    const one = edit(start, moveTo(10))
    const two = edit(one, rename("Plan"))

    expect(undo(two).flow).toBe(one.flow)
    expect(undo(undo(two)).flow).toBe(start.flow)
    expect(redo(undo(undo(two))).flow).toBe(one.flow)
    expect(redo(redo(undo(undo(two)))).flow).toBe(two.flow)
  })

  it("does nothing with nothing to undo or redo", () => {
    const start = startDraft(twoNodes())
    expect(undo(start)).toBe(start)
    expect(redo(start)).toBe(start)
  })

  it("makes no step for an edit that changes nothing", () => {
    const start = startDraft(twoNodes())
    expect(edit(start, moveTo(200))).toBe(start)
  })

  it("forgets what was undone once a new edit is made", () => {
    const back = undo(edit(startDraft(twoNodes()), moveTo(10)))
    const branched = edit(back, rename("Plan"))
    expect(branched.future).toEqual([])
    expect(redo(branched)).toBe(branched)
  })

  it("makes a drag one step, however many moves it sends", () => {
    let state = startDraft(twoNodes())
    for (let x = 201; x <= 260; x++) state = edit(state, moveTo(x), "drag")
    state = endGroup(state)

    expect(state.past).toHaveLength(1)
    expect(undo(state).flow.nodes[1]).toMatchObject({ x: 200 })
  })

  it("starts a new step after endGroup, even in the same group", () => {
    let state = edit(startDraft(twoNodes()), rename("P"), "field:node:label")
    state = edit(state, rename("Pl"), "field:node:label")
    state = endGroup(state)
    state = edit(state, rename("Plan"), "field:node:label")

    expect(state.past).toHaveLength(2)
    expect(undo(state).flow.nodes[1]).toMatchObject({ label: "Pl" })
  })

  it("starts a new step when the group changes", () => {
    let state = edit(startDraft(twoNodes()), rename("Plan"), "field:node:label")
    state = edit(state, moveTo(10), "drag")
    expect(state.past).toHaveLength(2)
  })

  it("starts a new step after an undo, even in the same group", () => {
    let state = edit(startDraft(twoNodes()), rename("A"), "field:node:label")
    state = edit(state, rename("AB"), "field:node:label")
    state = edit(undo(state), rename("C"), "field:node:label")
    expect(state.past).toHaveLength(1)
    expect(undo(state).flow.nodes[1]).toMatchObject({ label: "Agent" })
  })

  it("keeps at most HISTORY_LIMIT steps", () => {
    let state = startDraft(twoNodes())
    for (let x = 1; x <= HISTORY_LIMIT + 5; x++) state = edit(state, moveTo(x))
    expect(state.past).toHaveLength(HISTORY_LIMIT)
  })
})

describe("undo across a save", () => {
  it("makes the draft dirty again, and redo back to the save makes it clean", () => {
    const edited = edit(startDraft(twoNodes()), moveTo(10))
    const saved = markSaved(edited, { ...edited.flow, version: 1 })

    const undone = undo(saved)
    expect(isDirty(undone)).toBe(true)
    expect(undone.flow.nodes[1]).toMatchObject({ x: 200 })
    expect(isDirty(redo(undone))).toBe(false)
  })

  it("keeps the saved version and id on every step, so saving an undo doesn't resave an old version", () => {
    let state = edit(startDraft(twoNodes()), f => updateFlow(f, { id: "ticket-to-pr" }))
    state = edit(state, moveTo(10))
    state = markSaved(state, { ...state.flow, version: 1 })

    const first = undo(undo(state))
    expect(first.flow).toMatchObject({ id: "ticket-to-pr", version: 1 })
  })

  function moveTo(x: number) {
    return (f: Flow) => moveNode(f, "agent", x, 0)
  }
})

describe("bend points", () => {
  const id = "trigger-agent"
  const points = [{ x: 100, y: 50 }, { x: 100, y: 150 }]
  const bent = () => setEdgePoints(twoNodes(), id, points)

  it("sets, replaces and clears an edge's points, leaving no key when cleared", () => {
    expect(bent().edges[0]!.points).toEqual(points)
    expect(setEdgePoints(bent(), id, [{ x: 1, y: 2 }]).edges[0]!.points).toEqual([{ x: 1, y: 2 }])
    expect("points" in setEdgePoints(bent(), id, []).edges[0]!).toBe(false)
    const plain = twoNodes()
    expect(setEdgePoints(plain, id, [])).toBe(plain)
  })

  it("stay where they are when a node moves", () => {
    expect(moveNode(bent(), "agent", 400, 300).edges[0]!.points).toEqual(points)
  })

  it("are cleared by Tidy, and one undo brings them and the positions back", () => {
    const flow = bent()
    const tidied = edit(startDraft(flow), f => placeNodes(f, new Map([["agent", { x: 500, y: 0 }]])))
    expect("points" in tidied.flow.edges[0]!).toBe(false)
    expect(undo(tidied).flow).toBe(flow)
  })

  it("are cleared by Tidy even when no node moves", () => {
    const flow = bent()
    const same = new Map(flow.nodes.map(n => [n.id, { x: n.x, y: n.y }]))
    expect(placeNodes(flow, same).edges[0]!.points).toBeUndefined()
  })

  it("survive a save as JSON and pass the schema", () => {
    const saved = JSON.parse(JSON.stringify(bent()))
    const result = validateFlow(saved)
    expect(result.ok && result.flow.edges.find(e => e.id === id)?.points).toEqual(points)
  })
})

describe("updateEdge moving an edge to another source", () => {
  it("puts it on the new source's default port, dropping the old port's when and label, and settles a guess", () => {
    let flow = twoNodes()
    flow = addNode(flow, newNode(flow, "gate", 100, 100))
    flow = connect(flow, { ...newEdge(flow, "gate", "agent", "fail"), guessed: true })

    expect(updateEdge(flow, "gate-agent", { from: { node: "trigger", port: "fail" } }).edges.find(e => e.id === "gate-agent")).toEqual({ id: "gate-agent", from: { node: "trigger", port: "out" }, to: { node: "agent", port: "in" } })
  })

  it("keeps the port when the source stays", () => {
    let flow = twoNodes()
    flow = addNode(flow, newNode(flow, "gate", 100, 100))
    flow = connect(flow, newEdge(flow, "gate", "agent", "fail"))

    expect(updateEdge(flow, "gate-agent", { to: { node: "trigger", port: "in" } }).edges.find(e => e.id === "gate-agent")!.from.port).toBe("fail")
  })
})

describe("openAsDraft", () => {
  const live = { ...twoNodes(), id: "bug-fix", version: 15 }
  const v12 = { ...emptyFlow(), id: "bug-fix", name: "Bug fix, as it was", version: 12 }

  it("puts the old graph in the draft at the live file's version, so Save is an ordinary save", () => {
    const state = openAsDraft(startDraft(live), v12, { version: 12, hash: "aaaaaaaaaaaa" })

    expect(state.flow).toMatchObject({ name: "Bug fix, as it was", version: 15, nodes: [] })
    expect(state.restoredFrom).toEqual({ version: 12, hash: "aaaaaaaaaaaa" })
    expect(state.saved).toBe(live)
    expect(isDirty(state)).toBe(true)
  })

  it("is forgotten once saved, or when discarded", () => {
    const state = openAsDraft(startDraft(live), v12, { version: 12, hash: null })

    expect(markSaved(state, { ...state.flow, version: 16 }).restoredFrom).toBeUndefined()
    const discarded = discardRestore(state)
    expect(discarded.restoredFrom).toBeUndefined()
    expect(discarded.flow).toBe(live)
    expect(undo(discarded).flow).toBe(state.flow)
  })

  it("is undone with the step that opened it, and comes back with its redo", () => {
    const opened = openAsDraft(startDraft(live), v12, { version: 12, hash: "aaaaaaaaaaaa" })
    const edited = edit(opened, f => updateFlow(f, { name: "Bug fix, v12 tweaked" }))
    const back = undo(undo(edited))

    expect(back.flow).toBe(live)
    expect(back.restoredFrom).toBeUndefined()
    expect(edit(back, f => updateFlow(f, { name: "Later" })).restoredFrom).toBeUndefined()
    expect(redo(back).restoredFrom).toEqual({ version: 12, hash: "aaaaaaaaaaaa" })
    expect(redo(redo(back))).toMatchObject({ flow: edited.flow, restoredFrom: { version: 12 } })
    expect(undo(edited).restoredFrom).toEqual({ version: 12, hash: "aaaaaaaaaaaa" })
  })

  it("leaves the draft alone for another Flow's version", () => {
    const state = startDraft(live)

    expect(openAsDraft(state, { ...v12, id: "other" }, { version: 12, hash: null })).toBe(state)
  })

  it("keeps marks only for steps still in the history", () => {
    let state = openAsDraft(startDraft(live), v12, { version: 12, hash: null })
    for (let x = 1; x <= HISTORY_LIMIT + 5; x++) state = edit(state, f => updateFlow(f, { name: `n${x}` }))

    expect(state.marks?.size).toBeLessThanOrEqual(HISTORY_LIMIT)
    expect([...state.marks!.keys()].every(f => state.past.includes(f) || state.future.includes(f))).toBe(true)
    expect(markSaved(state, state.flow).marks).toBeUndefined()
  })

  it("comes back when a discard is undone, and goes again with its redo", () => {
    const discarded = discardRestore(openAsDraft(startDraft(live), v12, { version: 12, hash: null }))
    const undone = undo(discarded)

    expect(undone.restoredFrom).toEqual({ version: 12, hash: null })
    expect(redo(undone).restoredFrom).toBeUndefined()
  })
})

describe("notes", () => {
  const withNote = () => addNote(twoNodes(), newNote(twoNodes(), 40.4, 80.6))

  it("adds a yellow 320×200 note with placeholder text and an id no note has", () => {
    const flow = withNote()
    expect(flow.notes).toEqual([expect.objectContaining({ id: "note", x: 40, y: 81, width: 320, height: 200, color: "yellow" })])
    expect(flow.notes![0]!.text).toMatch(/^## /)
    expect(newNote(flow, 0, 0).id).toBe("note-2")
    expect(validateFlow(flow).ok).toBe(true)
  })

  it("moves, resizes, recolours and rewrites a note, leaving the Nodes where they are", () => {
    let flow = withNote()
    flow = moveNote(flow, "note", 160, 32)
    flow = resizeNote(flow, "note", { x: 144, y: 32, width: 660, height: 270 })
    flow = updateNote(flow, "note", { color: "blue", text: "# Why" })
    expect(flow.notes![0]).toMatchObject({ x: 144, y: 32, width: 660, height: 270, color: "blue", text: "# Why" })
    expect(flow.nodes).toEqual(twoNodes().nodes)
  })

  it("leaves the Flow as it is when nothing changes", () => {
    const flow = withNote()
    expect(moveNote(flow, "note", 40, 81)).toBe(flow)
    expect(moveNote(flow, "gone", 0, 0)).toBe(flow)
    expect(removeNotes(flow, ["gone"])).toBe(flow)
  })

  it("drops `notes` when the last one is removed, so the saved file stays clean", () => {
    const flow = removeNotes(withNote(), ["note"])
    expect("notes" in flow).toBe(false)
  })

  it("undoes and redoes each note edit as one step, and a text edit session as one", () => {
    let s = startDraft(twoNodes())
    s = edit(s, f => addNote(f, newNote(f, 0, 0)))
    s = edit(s, f => resizeNote(f, "note", { x: 0, y: 0, width: 400, height: 300 }))
    s = edit(s, f => updateNote(f, "note", { text: "a" }), "note:note:text")
    s = edit(s, f => updateNote(f, "note", { text: "ab" }), "note:note:text")
    s = endGroup(s)
    expect(s.flow.notes![0]).toMatchObject({ text: "ab", width: 400 })
    s = undo(s)
    expect(s.flow.notes![0]).toMatchObject({ text: "## Note\n\nWrite markdown here.", width: 400 })
    s = undo(s)
    expect(s.flow.notes![0]!.width).toBe(320)
    s = undo(s)
    expect(s.flow.notes).toBeUndefined()
    s = redo(redo(redo(s)))
    expect(s.flow.notes![0]).toMatchObject({ text: "ab", width: 400 })
  })
})
