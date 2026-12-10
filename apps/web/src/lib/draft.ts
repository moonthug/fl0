import { useCallback, useMemo, useState } from "react"
import { Node, type Flow, type FlowEdge as Edge, type FlowNode, type NodeType } from "@fl0/graph"

// The fields each type needs beyond id, label and position; the schema fills in its own defaults.
const REQUIRED: Record<NodeType, Record<string, unknown>> = {
  trigger: { source: "manual" },
  agent: { prompt: "", output: {} },
  script: { cmd: ["true"] },
  gate: { cmd: ["true"] },
  decision: { mode: "expr", expr: "true" },
  store: { adapter: "", op: "" },
  human: { channel: "ui", question: "", timeoutMin: 60 },
  subflow: { flow: "" },
}

// `taken` is the ids of saved Flows, so a second New Flow doesn't overwrite the first.
export function emptyFlow(taken: Iterable<string> = []): Flow {
  return {
    id: uniqueId("new-flow", taken),
    name: "New Flow",
    version: 0,
    policy: { budgetUsd: 5, guard: [], protect: [] },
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

// A node of `type` at (x, y) that passes the schema, with an id no node in `flow` has.
export function newNode(flow: Flow, type: NodeType, x: number, y: number): FlowNode {
  const id = uniqueId(type, flow.nodes.map(n => n.id))
  const label = type[0]!.toUpperCase() + type.slice(1)

  return Node.parse({ id, label, x: Math.round(x), y: Math.round(y), type, ...REQUIRED[type] })
}

export function newEdge(flow: Flow, from: string, to: string): Edge {
  return { id: uniqueId(`${from}-${to}`, flow.edges.map(e => e.id)), from, to }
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
  if (!flow.edges.some(e => e.id === id)) return flow

  return { ...flow, edges: flow.edges.map(e => (e.id === id ? { ...e, ...patch } : e)) }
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

export type DraftState = { initial: Flow; flow: Flow; saved: Flow }

export function startDraft(initial: Flow): DraftState {
  return { initial, flow: initial, saved: initial }
}

// Ops return the same Flow when nothing changed, so identity with the saved Flow is what `dirty` means.
export function isDirty(state: DraftState): boolean {
  return state.flow !== state.saved
}

export function markSaved(state: DraftState, flow: Flow): DraftState {
  return { ...state, flow, saved: flow }
}

export type FlowDraft = {
  flow: Flow
  dirty: boolean
  addNode(node: FlowNode): void
  removeNodes(ids: string[]): void
  connect(edge: Edge): void
  removeEdges(ids: string[]): void
  updateNode(id: string, patch: Partial<FlowNode>): void
  updateEdge(id: string, patch: Partial<Edge>): void
  moveNode(id: string, x: number, y: number): void
  updateFlow(patch: FlowPatch): void
  markSaved(flow: Flow): void
}

// Passing a different `initial` (another Flow loaded, or a new one) starts the draft over from it.
export function useFlowDraft(initial: Flow): FlowDraft {
  const [state, setState] = useState(() => startDraft(initial))
  const current = state.initial === initial ? state : startDraft(initial)
  if (current !== state) setState(current)

  const edit = useCallback((op: (flow: Flow) => Flow) => {
    setState(s => {
      const flow = op(s.flow)

      return flow === s.flow ? s : { ...s, flow }
    })
  }, [])

  const ops = useMemo(() => ({
    addNode: (node: FlowNode) => edit(f => addNode(f, node)),
    removeNodes: (ids: string[]) => edit(f => removeNodes(f, ids)),
    connect: (edge: Edge) => edit(f => connect(f, edge)),
    removeEdges: (ids: string[]) => edit(f => removeEdges(f, ids)),
    updateNode: (id: string, patch: Partial<FlowNode>) => edit(f => updateNode(f, id, patch)),
    updateEdge: (id: string, patch: Partial<Edge>) => edit(f => updateEdge(f, id, patch)),
    moveNode: (id: string, x: number, y: number) => edit(f => moveNode(f, id, x, y)),
    updateFlow: (patch: FlowPatch) => edit(f => updateFlow(f, patch)),
    markSaved: (flow: Flow) => setState(s => markSaved(s, flow)),
  }), [edit])

  return { flow: current.flow, dirty: isDirty(current), ...ops }
}
