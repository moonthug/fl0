import { useMemo, useState } from "react"
import { FLOW_FORMAT, Node, PORTS, RUN_SOURCE, type Flow, type FlowEdge as Edge, type FlowNode, type NodeType } from "@fl0/graph"
import { portOfHandle } from "./ports.ts"

// The fields each type needs beyond id, label and position; the schema fills in its own defaults.
const REQUIRED: Record<NodeType, Record<string, unknown>> = {
  trigger: { source: "manual" },
  agent: { prompt: "", output: {} },
  script: { cmd: ["true"] },
  gate: { cmd: ["true"] },
  decision: { mode: "expr", expr: "true" },
  store: { adapter: "", op: "" },
  human: { channels: [{ type: "ui" }], question: "", timeoutMin: 60 },
  subflow: { flow: "" },
  end: { outcome: "succeeded" },
}

// `taken` is the ids of saved Flows, so a second New Flow doesn't overwrite the first.
export function emptyFlow(taken: Iterable<string> = []): Flow {
  return {
    id: uniqueId("new-flow", taken),
    name: "New Flow",
    version: 0,
    format: FLOW_FORMAT,
    policy: { budgetUsd: 5, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] },
    workspace: { type: "shared" },
    nodes: [],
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
  const label = type[0]!.toUpperCase() + type.slice(1)

  return Node.parse({ id, label, x: Math.round(x), y: Math.round(y), type, ...REQUIRED[type] })
}

// A node of `type` at (x, y) that passes the schema, with an id no node in `flow` has.
export function newNode(flow: Flow, type: NodeType, x: number, y: number): FlowNode {
  return draftNode(type, uniqueId(type, flow.nodes.map(n => n.id)), x, y)
}

// The engine still routes on `when`, so a branch port's edge carries its test, in the form the upgrade reads back as that port.
const BRANCH_WHEN: Partial<Record<NodeType, Record<string, string>>> = {
  decision: { yes: "output = true", no: "output = false" },
  gate: { pass: "output.exitCode = 0", fail: "output.exitCode != 0" },
}

// `handle` is the source handle it was dragged from, whose port the Edge leaves on; any other handle gives the source's default port.
export function newEdge(flow: Flow, from: string, to: string, handle?: string | null): Edge {
  const id = uniqueId(`${from}-${to}`, flow.edges.map(e => e.id))
  // The run has only an error port, so an edge drawn from its marker leaves on it.
  if (from === RUN_SOURCE) return { id, from, to, port: "error" }
  const type = flow.nodes.find(n => n.id === from)?.type
  if (!type) return { id, from, to }
  const port = portOfHandle(handle)
  const ports = PORTS[type]

  // An End has no port, so its edge has none either and validation refuses it.
  if (ports.length === 0) return { id, from, to }
  const chosen = ports.some(p => p.id === port) ? port! : ports[0]!.id
  const when = BRANCH_WHEN[type]?.[chosen]

  return { id, from, to, port: chosen, ...(when && { when, label: chosen }) }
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
    edges: flow.edges.filter(e => !gone.has(e.from) && !gone.has(e.to)),
  }
}

// An edge with a known id replaces it; one that repeats an existing from → to is ignored.
export function connect(flow: Flow, edge: Edge): Flow {
  const others = flow.edges.filter(e => e.id !== edge.id)
  if (others.some(e => e.from === edge.from && e.to === edge.to)) return flow

  return { ...flow, edges: [...others, edge] }
}

export function removeEdges(flow: Flow, ids: string[]): Flow {
  const gone = new Set(ids)
  if (!flow.edges.some(e => gone.has(e.id))) return flow

  return { ...flow, edges: flow.edges.filter(e => !gone.has(e.id)) }
}

// Renaming a node's id carries its edges along with it.
export function updateNode(flow: Flow, id: string, patch: Partial<FlowNode>): Flow {
  const node = flow.nodes.find(n => n.id === id)
  if (!node) return flow
  const next = { ...node, ...patch } as FlowNode
  const to = next.id

  return {
    ...flow,
    nodes: flow.nodes.map(n => (n.id === id ? next : n)),
    edges: to === id ? flow.edges : flow.edges.map(e => ({ ...e, from: e.from === id ? to : e.from, to: e.to === id ? to : e.to })),
  }
}

export function updateEdge(flow: Flow, id: string, patch: Partial<Edge>): Flow {
  const edge = flow.edges.find(e => e.id === id)
  if (!edge) return flow
  // A new source has its own ports, so the edge leaves on its default, with that port's when, as one drawn from it with no handle would.
  if (patch.from !== undefined && patch.from !== edge.from) {
    const fresh = newEdge(flow, patch.from, edge.to)
    patch = { ...patch, port: fresh.port, when: fresh.when, label: fresh.label, guessed: undefined }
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
export type FlowPatch = Partial<Pick<Flow, "id" | "name" | "policy" | "workspace">>

export function updateFlow(flow: Flow, patch: FlowPatch): Flow {
  const changed = (Object.keys(patch) as (keyof FlowPatch)[]).some(k => JSON.stringify(patch[k]) !== JSON.stringify(flow[k]))

  return changed ? { ...flow, ...patch } : flow
}

export function moveNode(flow: Flow, id: string, x: number, y: number): Flow {
  const node = flow.nodes.find(n => n.id === id)
  if (!node || (node.x === x && node.y === y)) return flow

  return { ...flow, nodes: flow.nodes.map(n => (n.id === id ? { ...n, x, y } : n)) }
}

// Writes Tidy's positions into the draft, so a save keeps the layout; Tidy re-routes every edge, so bend points go too.
export function placeNodes(flow: Flow, positions: ReadonlyMap<string, { x: number; y: number }>): Flow {
  const moved = flow.nodes.some(n => {
    const p = positions.get(n.id)
    return p && (p.x !== n.x || p.y !== n.y)
  })
  const bent = flow.edges.some(e => e.points)
  if (!moved && !bent) return flow

  return {
    ...flow,
    nodes: moved ? flow.nodes.map(n => ({ ...n, ...positions.get(n.id) })) : flow.nodes,
    edges: bent ? flow.edges.map(({ points: _, ...e }) => e) : flow.edges,
  }
}

// `past` and `future` are the Flows undo and redo step to; `group` names the step the last edit belongs to.
export type DraftState = { initial: Flow; flow: Flow; saved: Flow; past: Flow[]; future: Flow[]; group?: string }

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

  return { ...state, flow, past: [...state.past, state.flow].slice(-HISTORY_LIMIT), future: [], group }
}

// The next edit starts its own undo step, even in the same group: a drag ended, a field lost focus.
export function endGroup(state: DraftState): DraftState {
  return state.group === undefined ? state : { ...state, group: undefined }
}

export function undo(state: DraftState): DraftState {
  const flow = state.past.at(-1)
  if (!flow) return state

  return { ...state, flow, past: state.past.slice(0, -1), future: [state.flow, ...state.future], group: undefined }
}

export function redo(state: DraftState): DraftState {
  const [flow, ...future] = state.future
  if (!flow) return state

  return { ...state, flow, past: [...state.past, state.flow], future, group: undefined }
}

// The server gives a saved Flow its version (and a new one its id), so every step carries them: undoing past a save must not resave an old version.
export function markSaved(state: DraftState, flow: Flow): DraftState {
  const rebase = (f: Flow) => (f.id === flow.id && f.version === flow.version ? f : { ...f, id: flow.id, version: flow.version })

  return { ...state, flow, saved: flow, past: state.past.map(rebase), future: state.future.map(rebase), group: undefined }
}

export type FlowDraft = {
  flow: Flow
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  addNode(node: FlowNode): void
  // Nodes and edges removed together, such as by the Delete key, are one undo step.
  remove(nodeIds: string[], edgeIds: string[]): void
  connect(edge: Edge): void
  updateNode(id: string, patch: Partial<FlowNode>): void
  updateEdge(id: string, patch: Partial<Edge>): void
  // `dragging` joins the move to the drag's undo step; call endGroup when the drag stops.
  moveNode(id: string, x: number, y: number, dragging?: boolean): void
  placeNodes(positions: ReadonlyMap<string, { x: number; y: number }>): void
  // `dragging` joins the change to the drag's undo step, as moveNode does.
  setEdgePoints(id: string, points: readonly { x: number; y: number }[], dragging?: boolean): void
  updateFlow(patch: FlowPatch): void
  endGroup(): void
  undo(): void
  redo(): void
  markSaved(flow: Flow): void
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
      remove: (nodeIds: string[], edgeIds: string[]) => change(f => removeEdges(removeNodes(f, nodeIds), edgeIds)),
      connect: (edge: Edge) => change(f => connect(f, edge)),
      updateNode: (id: string, patch: Partial<FlowNode>) => change(f => updateNode(f, id, patch), field("node", patch)),
      updateEdge: (id: string, patch: Partial<Edge>) => change(f => updateEdge(f, id, patch), field("edge", patch)),
      moveNode: (id: string, x: number, y: number, dragging?: boolean) => change(f => moveNode(f, id, x, y), dragging ? "drag" : undefined),
      placeNodes: (positions: ReadonlyMap<string, { x: number; y: number }>) => change(f => placeNodes(f, positions)),
      setEdgePoints: (id: string, points: readonly { x: number; y: number }[], dragging?: boolean) =>
        change(f => setEdgePoints(f, id, points), dragging ? `points:${id}` : undefined),
      updateFlow: (patch: FlowPatch) => change(f => updateFlow(f, patch), field("flow", patch)),
      endGroup: () => setState(endGroup),
      undo: () => setState(undo),
      redo: () => setState(redo),
      markSaved: (flow: Flow) => setState(s => markSaved(s, flow)),
    }
  }, [])

  return { flow: current.flow, dirty: isDirty(current), canUndo: current.past.length > 0, canRedo: current.future.length > 0, ...ops }
}
