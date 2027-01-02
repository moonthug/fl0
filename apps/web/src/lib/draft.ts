import { useMemo, useState } from "react"
import { FLOW_FORMAT, IN_PORT, isSwitch, Node, portsOf, RUN_SOURCE, type Flow, type FlowEdge as Edge, type FlowNode, type FlowNote, type NodeType } from "@fl0/graph"
import { portOfHandle } from "./ports.ts"
import { typeName } from "../nodes/typeName.ts"

// The fields each type needs beyond id, label and position; the schema fills in its own defaults.
const REQUIRED: Record<NodeType, Record<string, unknown>> = {
  trigger: { source: "manual" },
  agent: { prompt: "", output: {} },
  script: { shell: "sh", script: "" },
  gate: { shell: "sh", script: "" },
  decision: { mode: "expr", expr: "true" },
  store: { adapter: "", op: "" },
  human: { channels: [{ type: "ui" }], question: "", timeoutMin: 60 },
  subflow: { flow: "" },
  end: { outcome: "succeeded" },
}

// `taken` is the ids of saved Flows, so a second New Flow doesn't overwrite the first.
// A Subflow starts with the manual trigger its parent's input fills, and no outputs yet (ADR 0031).
export function emptyFlow(taken: Iterable<string> = [], kind: "flow" | "subflow" = "flow"): Flow {
  const subflow = kind === "subflow"

  return {
    id: uniqueId(subflow ? "new-subflow" : "new-flow", taken),
    name: subflow ? "New Subflow" : "New Flow",
    ...(subflow && { kind, outputs: [] }),
    version: 0,
    format: FLOW_FORMAT,
    policy: { budgetUsd: 5, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] },
    workspace: { type: "shared" },
    nodes: subflow ? [{ ...draftNode("trigger", "inputs", 0, 0), label: "Inputs", inputs: [] } as FlowNode] : [],
    edges: [],
  }
}

// `base`, then `base-2`, `base-3`…: the first that no id in `taken` uses.
export function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  if (!used.has(base)) return base
  let n = 2
  while (used.has(`${base}-${n}`)) n++

  return `${base}-${n}`
}

// The node the palette's `type` entry would create, so the palette shows that node's icon.
export function draftNode(type: NodeType, id: string = type, x = 0, y = 0): FlowNode {
  return Node.parse({ id, label: typeName(type), x: Math.round(x), y: Math.round(y), type, ...REQUIRED[type] })
}

// A node of `type` at (x, y) that passes the schema, with an id no node in `flow` has.
export function newNode(flow: Flow, type: NodeType, x: number, y: number): FlowNode {
  return draftNode(type, uniqueId(type, flow.nodes.map(n => n.id)), x, y)
}

// A switch's rows name its ports, so its edges need no label.
// The engine routes on the port alone, so a branch's edge carries no `when`: one that restated its port would be a second test, which a judge's output never passes.
const BRANCH_LABELLED: NodeType[] = ["decision", "gate"]

// `handle` is the source handle it was dragged from, whose port the Edge leaves on; any other handle gives the source's default port.
export function newEdge(flow: Flow, from: string, to: string, handle?: string | null): Edge {
  const id = uniqueId(`${from}-${to}`, flow.edges.map(e => e.id))
  // The run has only an error port, so an edge drawn from its marker leaves on it.
  const edge = (port: string): Edge => ({ id, from: { node: from, port }, to: { node: to, port: IN_PORT } })
  if (from === RUN_SOURCE) return edge("error")
  const source = flow.nodes.find(n => n.id === from)
  const ports = source ? portsOf(source) : []

  // An End has no way out, so validation refuses its edge whatever the port.
  if (!source || ports.length === 0) return edge("out")
  const port = portOfHandle(handle)
  const chosen = ports.some(p => p.id === port) ? port! : ports[0]!.id

  return { ...edge(chosen), ...(BRANCH_LABELLED.includes(source.type) && !isSwitch(source) && { label: chosen }) }
}

export const NOTE_SIZE = { width: 320, height: 200 }
export const NOTE_PLACEHOLDER = "## Note\n\nWrite markdown here."

// A yellow note at (x, y), with an id no note in `flow` has; a note may share a Node's id, as the canvas prefixes it.
export function newNote(flow: Flow, x: number, y: number): FlowNote {
  return { id: uniqueId("note", (flow.notes ?? []).map(n => n.id)), x: Math.round(x), y: Math.round(y), ...NOTE_SIZE, text: NOTE_PLACEHOLDER, color: "yellow" }
}

export function addNote(flow: Flow, note: FlowNote): Flow {
  return { ...flow, notes: [...(flow.notes ?? []).filter(n => n.id !== note.id), note] }
}

export function updateNote(flow: Flow, id: string, patch: Partial<Omit<FlowNote, "id">>): Flow {
  const note = flow.notes?.find(n => n.id === id)
  if (!note || Object.entries(patch).every(([k, v]) => note[k as keyof FlowNote] === v)) return flow

  return { ...flow, notes: flow.notes!.map(n => (n.id === id ? { ...n, ...patch } : n)) }
}

export const moveNote = (flow: Flow, id: string, x: number, y: number): Flow => updateNote(flow, id, { x, y })

export const resizeNote = (flow: Flow, id: string, box: { x: number; y: number; width: number; height: number }): Flow => updateNote(flow, id, box)

// The last note removed takes `notes` with it, so a saved file without notes stays as it was.
export function removeNotes(flow: Flow, ids: string[]): Flow {
  const gone = new Set(ids)
  if (!flow.notes?.some(n => gone.has(n.id))) return flow
  const { notes, ...rest } = flow
  const kept = notes.filter(n => !gone.has(n.id))

  return kept.length ? { ...rest, notes: kept } : rest
}

export function addNode(flow: Flow, node: FlowNode): Flow {
  return { ...flow, nodes: [...flow.nodes.filter(n => n.id !== node.id), node] }
}

export function removeNodes(flow: Flow, ids: string[]): Flow {
  const gone = new Set(ids)
  if (!flow.nodes.some(n => gone.has(n.id))) return flow

  return {
    ...flow,
    nodes: flow.nodes.filter(n => !gone.has(n.id)),
    edges: flow.edges.filter(e => !gone.has(e.from.node) && !gone.has(e.to.node)),
  }
}

// An edge with a known id replaces it; one that repeats an existing from → to is ignored.
export function connect(flow: Flow, edge: Edge): Flow {
  const others = flow.edges.filter(e => e.id !== edge.id)
  if (others.some(e => e.from.node === edge.from.node && e.to.node === edge.to.node)) return flow

  return { ...flow, edges: [...others, edge] }
}

export function removeEdges(flow: Flow, ids: string[]): Flow {
  const gone = new Set(ids)
  if (!flow.edges.some(e => gone.has(e.id))) return flow

  return { ...flow, edges: flow.edges.filter(e => !gone.has(e.id)) }
}

// The edges of a decision whose ways out an edit changed: a switch's case renamed takes its edges along, one removed takes them away, and yes and no carry over between a boolean and a switch.
function reported(edges: Edge[], before: FlowNode, after: FlowNode): Edge[] {
  if (before.type !== "decision" || after.type !== "decision" || !(isSwitch(before) || isSwitch(after))) return edges
  const [was, now] = [portsOf(before).map(p => p.id), portsOf(after).map(p => p.id)]
  const renamed = new Map<string, string>()

  if (isSwitch(before) !== isSwitch(after)) {
    renamed.set(was[0]!, now[0]!)
    renamed.set(was.at(-1)!, now.at(-1)!)
  } else if (was.length === now.length) {
    const changed = was.flatMap((id, i) => (id === now[i] ? [] : [i]))
    if (changed.length === 1) renamed.set(was[changed[0]!]!, now[changed[0]!]!)
  }

  return edges.flatMap(e => {
    const old = e.from.port
    if (e.from.node !== before.id || !was.includes(old)) return [e]
    const port = renamed.get(old) ?? old
    if (!now.includes(port)) return []
    if (port === old) return [e]
    // A label that only said the port's name would now say the old one.
    const { label, ...rest } = e

    return [{ ...rest, from: { ...e.from, port }, ...(label !== undefined && label !== old && { label }) }]
  })
}

// A boolean made a switch starts with its expression as the first case, so it still decides the same way; made a boolean again, it takes that case's.
function withMode(before: FlowNode, after: FlowNode): FlowNode {
  if (before.type !== "decision" || after.type !== "decision" || before.mode === after.mode) return after
  if (after.mode === "switch" && !after.cases?.length) return { ...after, cases: [{ id: "yes", when: before.expr || "true" }] }
  if (after.mode === "expr" && !after.expr) return { ...after, expr: before.cases?.[0]?.when ?? "true" }

  return after
}

// Renaming a node's id carries its edges along with it.
export function updateNode(flow: Flow, id: string, patch: Partial<FlowNode>): Flow {
  const node = flow.nodes.find(n => n.id === id)
  if (!node) return flow
  const next = withMode(node, { ...node, ...patch } as FlowNode)
  const to = next.id
  const edges = reported(flow.edges, node, next)
  const renamed = <E extends { node: string }>(end: E): E => (end.node === id ? { ...end, node: to } : end)

  return {
    ...flow,
    nodes: flow.nodes.map(n => (n.id === id ? next : n)),
    edges: to === id ? edges : edges.map(e => ({ ...e, from: renamed(e.from), to: renamed(e.to) })),
  }
}

export function updateEdge(flow: Flow, id: string, patch: Partial<Edge>): Flow {
  const edge = flow.edges.find(e => e.id === id)
  if (!edge) return flow
  // A new source has its own ports, so the edge leaves on its default, with that port's when, as one drawn from it with no handle would.
  if (patch.from !== undefined && patch.from.node !== edge.from.node) {
    const fresh = newEdge(flow, patch.from.node, edge.to.node)
    patch = { ...patch, from: fresh.from, when: fresh.when, label: fresh.label, guessed: undefined }
  }

  // An undefined value removes the key, so a port or guess cleared saves as it was before.
  const apply = (e: Edge) => Object.fromEntries(Object.entries({ ...e, ...patch }).filter(([, v]) => v !== undefined)) as Edge

  return { ...flow, edges: flow.edges.map(e => (e.id === id ? apply(e) : e)) }
}

// An empty list drops the key, so a straightened edge saves as if it had never bent.
export function setEdgePoints(flow: Flow, id: string, points: readonly { x: number; y: number }[]): Flow {
  const edge = flow.edges.find(e => e.id === id)
  if (!edge || (!points.length && !edge.points)) return flow
  if (!points.length) {
    const { points: _, ...rest } = edge
    return { ...flow, edges: flow.edges.map(e => (e.id === id ? rest : e)) }
  }

  return updateEdge(flow, id, { points: [...points] })
}

// The Flow's own fields; its nodes, edges and version change only through their own ops and a save.
export type FlowPatch = Partial<Pick<Flow, "id" | "name" | "runTitle" | "policy" | "workspace" | "kind" | "outputs">>

export function updateFlow(flow: Flow, patch: FlowPatch): Flow {
  const changed = (Object.keys(patch) as (keyof FlowPatch)[]).some(k => JSON.stringify(patch[k]) !== JSON.stringify(flow[k]))

  if (!changed) return flow
  // An undefined value removes the key, so a Flow made a Flow again saves without kind or outputs.
  return Object.fromEntries(Object.entries({ ...flow, ...patch }).filter(([, v]) => v !== undefined)) as Flow
}

export function moveNode(flow: Flow, id: string, x: number, y: number): Flow {
  const node = flow.nodes.find(n => n.id === id)
  if (!node || (node.x === x && node.y === y)) return flow

  return { ...flow, nodes: flow.nodes.map(n => (n.id === id ? { ...n, x, y } : n)) }
}

// Writes a layout into the draft, so a save keeps it: each Node's place, and the edges given a route. Any other edge's bend points go, so it routes itself.
export function placeNodes(flow: Flow, positions: ReadonlyMap<string, { x: number; y: number }>, routes: ReadonlyMap<string, { x: number; y: number }[]> = new Map()): Flow {
  const moved = flow.nodes.some(n => {
    const p = positions.get(n.id)
    return p && (p.x !== n.x || p.y !== n.y)
  })
  const rerouted = flow.edges.some(e => JSON.stringify(e.points) !== JSON.stringify(routes.get(e.id)))
  if (!moved && !rerouted) return flow

  return {
    ...flow,
    nodes: moved ? flow.nodes.map(n => ({ ...n, ...positions.get(n.id) })) : flow.nodes,
    edges: rerouted ? flow.edges.map(({ points: _, ...e }) => (routes.has(e.id) ? { ...e, points: routes.get(e.id)! } : e)) : flow.edges,
  }
}

// The layout of a tidied copy of the Flow, and nothing else of it: the draft may have been edited while it was laid out.
export function takeLayout(flow: Flow, tidied: Flow): Flow {
  return placeNodes(
    flow,
    new Map(tidied.nodes.map(({ id, x, y }) => [id, { x, y }])),
    new Map(tidied.edges.flatMap(e => (e.points ? [[e.id, e.points] as const] : []))),
  )
}

// `past` and `future` are the Flows undo and redo step to; `group` names the step the last edit belongs to.
// `restoredFrom` is the old version an open-as-draft put in the draft, until it is saved or discarded.
export type RestoredFrom = { version: number; hash: string | null }
// `marks` holds the restoredFrom of each undo or redo step that had one, so stepping back past an open-as-draft forgets it and stepping forward brings it back.
export type DraftState = { initial: Flow; flow: Flow; saved: Flow; past: Flow[]; future: Flow[]; group?: string; restoredFrom?: RestoredFrom; marks?: ReadonlyMap<Flow, RestoredFrom> }

// The next state's marks: the step just left keeps its restoredFrom, and a step dropped from the history drops its mark.
function withMarks(state: DraftState, next: DraftState): DraftState {
  const kept = new Set([...next.past, ...next.future])
  const marks = new Map([...(state.marks ?? [])].filter(([flow]) => kept.has(flow)))
  if (state.restoredFrom && kept.has(state.flow)) marks.set(state.flow, state.restoredFrom)

  return { ...next, marks: marks.size > 0 ? marks : undefined }
}

// Older steps are dropped, so a long session doesn't hold every Flow it passed through.
export const HISTORY_LIMIT = 200

export function startDraft(initial: Flow): DraftState {
  return { initial, flow: initial, saved: initial, past: [], future: [] }
}

// Ops return the same Flow when nothing changed, so identity with the saved Flow is what `dirty` means.
export function isDirty(state: DraftState): boolean {
  return state.flow !== state.saved
}

// An edit in the same `group` as the one before it (one drag, typing in one field) joins its undo step.
export function edit(state: DraftState, op: (flow: Flow) => Flow, group?: string): DraftState {
  const flow = op(state.flow)
  if (flow === state.flow) return state
  if (group !== undefined && group === state.group) return { ...state, flow, future: [] }

  return withMarks(state, { ...state, flow, past: [...state.past, state.flow].slice(-HISTORY_LIMIT), future: [], group })
}

// The next edit starts its own undo step, even in the same group: a drag ended, a field lost focus.
export function endGroup(state: DraftState): DraftState {
  return state.group === undefined ? state : { ...state, group: undefined }
}

export function undo(state: DraftState): DraftState {
  const flow = state.past.at(-1)
  if (!flow) return state

  return withMarks(state, { ...state, flow, past: state.past.slice(0, -1), future: [state.flow, ...state.future], group: undefined, restoredFrom: state.marks?.get(flow) })
}

export function redo(state: DraftState): DraftState {
  const [flow, ...future] = state.future
  if (!flow) return state

  return withMarks(state, { ...state, flow, past: [...state.past, state.flow], future, group: undefined, restoredFrom: state.marks?.get(flow) })
}

// The server gives a saved Flow its version (and a new one its id), so every step carries them: undoing past a save must not resave an old version.
export function markSaved(state: DraftState, flow: Flow): DraftState {
  const rebase = (f: Flow) => (f.id === flow.id && f.version === flow.version ? f : { ...f, id: flow.id, version: flow.version })

  return { ...state, flow, saved: flow, past: state.past.map(rebase), future: state.future.map(rebase), group: undefined, restoredFrom: undefined, marks: undefined }
}

// An old version's graph in the draft at the live file's version, so Save writes the next version and its stale check still applies; nothing is written until then.
export function openAsDraft(state: DraftState, stored: Flow, from: RestoredFrom): DraftState {
  // Another Flow's version never lands in this draft, where Save would write it over this Flow's file.
  if (stored.id !== state.saved.id) return state
  const flow = { ...stored, id: state.saved.id, version: state.saved.version }

  return withMarks(state, { ...state, flow, past: [...state.past, state.flow].slice(-HISTORY_LIMIT), future: [], group: undefined, restoredFrom: from })
}

// Back to the live file, as one undo step.
export function discardRestore(state: DraftState): DraftState {
  return withMarks(state, { ...state, flow: state.saved, past: [...state.past, state.flow].slice(-HISTORY_LIMIT), future: [], group: undefined, restoredFrom: undefined })
}

export type FlowDraft = {
  flow: Flow
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  addNode(node: FlowNode): void
  // Nodes and edges removed together, such as by the Delete key, are one undo step.
  remove(nodeIds: string[], edgeIds: string[], noteIds?: string[]): void
  addNote(note: FlowNote): void
  // A text edit groups by note until endGroup, as an Inspector field does; `drag` joins the gesture's one step with every Node and note it moves.
  updateNote(id: string, patch: Partial<Omit<FlowNote, "id">>, group?: "text" | "drag"): void
  connect(edge: Edge): void
  updateNode(id: string, patch: Partial<FlowNode>): void
  updateEdge(id: string, patch: Partial<Edge>): void
  // `dragging` joins the move to the drag's undo step; call endGroup when the drag stops.
  moveNode(id: string, x: number, y: number, dragging?: boolean): void
  takeLayout(tidied: Flow): void
  // `dragging` joins the change to the drag's undo step, as moveNode does.
  setEdgePoints(id: string, points: readonly { x: number; y: number }[], dragging?: boolean): void
  updateFlow(patch: FlowPatch): void
  endGroup(): void
  undo(): void
  redo(): void
  markSaved(flow: Flow): void
  restoredFrom: RestoredFrom | undefined
  openAsDraft(stored: Flow, from: RestoredFrom): void
  discardRestore(): void
}

// Inspector edits group by field until endGroup (on blur), so typing a word is one undo step, not one per key.
const field = (kind: string, patch: object) => `field:${kind}:${Object.keys(patch).sort().join(",")}`

// Passing a different `initial` (another Flow loaded, or a new one) starts the draft over from it.
export function useFlowDraft(initial: Flow): FlowDraft {
  const [state, setState] = useState(() => startDraft(initial))
  const current = state.initial === initial ? state : startDraft(initial)
  if (current !== state) setState(current)

  const ops = useMemo(() => {
    const change = (op: (flow: Flow) => Flow, group?: string) => setState(s => edit(s, op, group))

    return {
      addNode: (node: FlowNode) => change(f => addNode(f, node)),
      remove: (nodeIds: string[], edgeIds: string[], noteIds: string[] = []) => change(f => removeNotes(removeEdges(removeNodes(f, nodeIds), edgeIds), noteIds)),
      addNote: (note: FlowNote) => change(f => addNote(f, note)),
      updateNote: (id: string, patch: Partial<Omit<FlowNote, "id">>, group?: "text" | "drag") => change(f => updateNote(f, id, patch), group === "drag" ? "drag" : group && `note:${id}:${group}`),
      connect: (edge: Edge) => change(f => connect(f, edge)),
      updateNode: (id: string, patch: Partial<FlowNode>) => change(f => updateNode(f, id, patch), field("node", patch)),
      updateEdge: (id: string, patch: Partial<Edge>) => change(f => updateEdge(f, id, patch), field("edge", patch)),
      moveNode: (id: string, x: number, y: number, dragging?: boolean) => change(f => moveNode(f, id, x, y), dragging ? "drag" : undefined),
      takeLayout: (tidied: Flow) => change(f => takeLayout(f, tidied)),
      setEdgePoints: (id: string, points: readonly { x: number; y: number }[], dragging?: boolean) =>
        change(f => setEdgePoints(f, id, points), dragging ? `points:${id}` : undefined),
      updateFlow: (patch: FlowPatch) => change(f => updateFlow(f, patch), field("flow", patch)),
      endGroup: () => setState(endGroup),
      undo: () => setState(undo),
      redo: () => setState(redo),
      markSaved: (flow: Flow) => setState(s => markSaved(s, flow)),
      openAsDraft: (stored: Flow, from: RestoredFrom) => setState(s => openAsDraft(s, stored, from)),
      discardRestore: () => setState(discardRestore),
    }
  }, [])

  return { flow: current.flow, dirty: isDirty(current), canUndo: current.past.length > 0, canRedo: current.future.length > 0, restoredFrom: current.restoredFrom, ...ops }
}
