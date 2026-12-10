import {
  Background, BackgroundVariant, Controls, MarkerType, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow,
  type Connection, type Dimensions, type EdgeChangeset, type NodeChangeset, type OnDelete,
} from "@xyflow/react"
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react"
import { validateFlow, type Flow, type NodeType } from "@fl0/graph"
import { Inspector } from "./components/Inspector.tsx"
import { NODE_DRAG_TYPE, Palette } from "./components/Palette.tsx"
import { SaveButton } from "./components/SaveButton.tsx"
import { api, type FlowEntry, type FlowSummary } from "./lib/api.ts"
import { emptyFlow, newEdge, newNode, placeNodes, useFlowDraft } from "./lib/draft.ts"
import { issueTargets, resolveTarget } from "./lib/issues.ts"
import { estimatedSize, layoutFlow } from "./lib/layout.ts"
import { toFlow, type CanvasNode } from "./lib/toFlow.ts"
import { LoopEdge } from "./edges/LoopEdge.tsx"
import { NodeCard } from "./nodes/NodeCard.tsx"

const nodeTypes = { step: NodeCard }
const edgeTypes = { loop: LoopEdge }

// The theme's --color-primary: a marker's colour goes into its element id, so it can't be a CSS variable.
const SELECTED_MARKER = { type: MarkerType.ArrowClosed, color: "#8592ff" }

// Half a NodeCard, so a dropped node lands centred on the pointer.
const DROP_OFFSET = { x: 96, y: 36 }

export type Selection = { kind: "node" | "edge"; id: string }

export function App() {
  return (
    <ReactFlowProvider>
      <Editor />
    </ReactFlowProvider>
  )
}

function Editor() {
  const [list, setList] = useState<FlowSummary[]>([])
  const [currentId, setCurrentId] = useState<string>()
  const [entry, setEntry] = useState<FlowEntry>()
  // The Flow the draft starts from: a loaded file, or an empty one from "New Flow".
  const [base, setBase] = useState<Flow>()
  const [selection, setSelection] = useState<Selection>()
  const [picked, setPicked] = useState<{ nodes: Set<string>; edges: Set<string> }>({ nodes: new Set(), edges: new Set() })
  const [measured, setMeasured] = useState<Map<string, Dimensions>>(new Map())
  const [showJson, setShowJson] = useState(false)
  const [error, setError] = useState<string>()
  const canvas = useRef<HTMLDivElement>(null)
  const { screenToFlowPosition, setViewport, fitView } = useReactFlow()

  const draft = useFlowDraft(base ?? EMPTY)
  const validation = useMemo(() => validateFlow(draft.flow), [draft.flow])
  const issues = validation.ok ? [] : validation.issues
  const [tidying, setTidying] = useState(false)
  // Set by Tidy; the fit waits for the effect after the new positions render, as fitting sooner frames the old layout.
  const fitAfterTidy = useRef(false)

  useEffect(() => {
    if (!fitAfterTidy.current) return
    fitAfterTidy.current = false
    void fitView({ duration: 300 })
  }, [draft.flow, fitView])

  // Also while typing in the inspector: its edits are draft steps too, and the browser's own undo can't reach them.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === "z" && !e.shiftKey) draft.undo()
      else if ((key === "z" && e.shiftKey) || (key === "y" && e.ctrlKey)) draft.redo()
      else return
      e.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [draft.undo, draft.redo])

  useEffect(() => {
    api.flows()
      .then(flows => {
        setList(flows)
        if (flows[0]) load(flows[0].id)
      })
      .catch(err => setError(String(err)))
  }, [])

  function load(id: string) {
    setCurrentId(id)
    api.flow(id)
      .then(e => {
        setEntry(e)
        if (e.ok) start(e.flow)
      })
      .catch(err => setError(String(err)))
  }

  // A first save creates the Flow's file, so the picker lists it and selects it; the draft carries on as it is.
  function onSaved(flow: Flow) {
    draft.markSaved(flow)
    setCurrentId(flow.id)
    api.flows().then(setList).catch(err => setError(String(err)))
  }

  function start(flow: Flow) {
    setBase(flow)
    setSelection(undefined)
    setPicked({ nodes: new Set(), edges: new Set() })
  }

  function newFlow() {
    setCurrentId(undefined)
    setEntry(undefined)
    start(emptyFlow(list.map(f => f.id)))
    // fitView has nothing to fit on an empty Flow, so the last Flow's zoom would carry over.
    void setViewport({ x: 0, y: 0, zoom: 1 })
  }

  const view = useMemo(() => {
    const { nodes, edges } = toFlow(draft.flow, issueTargets(draft.flow, issues))

    return {
      nodes: nodes.map((n): CanvasNode => ({ ...n, selected: picked.nodes.has(n.id), measured: measured.get(n.id) })),
      edges: edges.map(e => (picked.edges.has(e.id) ? { ...e, selected: true, markerEnd: SELECTED_MARKER } : e)),
    }
  }, [draft.flow, issues, picked, measured])

  function onNodesChange(changes: NodeChangeset<CanvasNode>) {
    const select: [string, boolean][] = []
    const sized: [string, Dimensions][] = []

    for (const c of changes.toArray()) {
      if (c.type === "position" && c.position) draft.moveNode(c.id, Math.round(c.position.x), Math.round(c.position.y), c.dragging)
      else if (c.type === "select") select.push([c.id, c.selected])
      else if (c.type === "dimensions" && c.dimensions) sized.push([c.id, c.dimensions])
    }

    if (select.length) setPicked(p => ({ ...p, nodes: toggled(p.nodes, select) }))
    if (sized.length) setMeasured(m => new Map([...m, ...sized]))
  }

  // Removals arrive in onDelete instead, which sees a node and its edges together, so deleting them is one undo step.
  function onEdgesChange(changes: EdgeChangeset) {
    const select: [string, boolean][] = []

    for (const c of changes.toArray()) {
      if (c.type === "select") select.push([c.id, c.selected])
    }

    if (select.length) setPicked(p => ({ ...p, edges: toggled(p.edges, select) }))
  }

  // The schema forbids edges into a trigger; repeats and self-edges are never what a drag meant.
  function isValidConnection({ source, target }: { source: string; target: string }) {
    const into = draft.flow.nodes.find(n => n.id === target)

    return source !== target && into?.type !== "trigger" && !draft.flow.edges.some(e => e.from === source && e.to === target)
  }

  const onDelete: OnDelete = ({ nodes, edges }) => draft.remove(nodes.map(n => n.id), edges.map(e => e.id))

  // Measured sizes where the canvas has drawn the node, so the layout leaves room for long labels and skills.
  async function tidy() {
    setTidying(true)
    try {
      const positions = await layoutFlow(draft.flow, n => measured.get(n.id) ?? estimatedSize(n))
      // An already tidy Flow doesn't change, so no render follows to fit after.
      if (placeNodes(draft.flow, positions) === draft.flow) return void fitView({ duration: 300 })
      fitAfterTidy.current = true
      draft.placeNodes(positions)
    } catch (err) {
      setError(String(err))
    } finally {
      setTidying(false)
    }
  }

  function onConnect({ source, target }: Connection) {
    draft.connect(newEdge(draft.flow, source, target))
  }

  function addAt(type: NodeType, screen: { x: number; y: number }) {
    const at = screenToFlowPosition(screen)
    const node = newNode(draft.flow, type, at.x - DROP_OFFSET.x, at.y - DROP_OFFSET.y)
    draft.addNode(node)
    setSelection({ kind: "node", id: node.id })
  }

  function onDrop(e: DragEvent) {
    const type = e.dataTransfer.getData(NODE_DRAG_TYPE) as NodeType
    if (!type) return
    e.preventDefault()
    addAt(type, { x: e.clientX, y: e.clientY })
  }

  function addInView(type: NodeType) {
    const box = canvas.current?.getBoundingClientRect()
    if (!box) return
    addAt(type, { x: box.left + box.width / 2, y: box.top + box.height / 2 })
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="navbar gap-3 border-b border-base-300 bg-base-200 px-4">
        <label htmlFor="palette" className="btn btn-ghost btn-sm btn-square lg:hidden" aria-label="Show node palette">☰</label>
        <span className="text-xl font-extrabold tracking-tight">fl0</span>
        <select className="select select-sm w-56" value={currentId ?? ""} onChange={e => load(e.target.value)} aria-label="Flow">
          {!currentId && <option value="" disabled>{draft.flow.name}</option>}
          {list.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <button type="button" className="btn btn-sm btn-primary" onClick={newFlow}>New Flow</button>
        <SaveButton flow={draft.flow} dirty={draft.dirty} issues={issues.length} onSaved={onSaved} />
        <div className="join">
          <button type="button" className="btn btn-sm btn-ghost join-item" onClick={draft.undo} disabled={!draft.canUndo} title="Undo (⌘Z)" aria-label="Undo">↶</button>
          <button type="button" className="btn btn-sm btn-ghost join-item" onClick={draft.redo} disabled={!draft.canRedo} title="Redo (⇧⌘Z)" aria-label="Redo">↷</button>
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={tidy} disabled={!base || tidying || draft.flow.nodes.length === 0} title="Lay the Flow out left to right">
          {tidying && <span className="loading loading-spinner loading-xs" />}
          Tidy
        </button>
        {validation.ok
          ? <span className="badge badge-success">valid</span>
          : <span className="badge badge-error">{issues.length} {issues.length === 1 ? "issue" : "issues"}</span>}
        {draft.dirty && <span className="badge badge-warning">unsaved</span>}
        <span className="flex-1" />
        <button type="button" className={`btn btn-sm ${showJson ? "btn-active" : "btn-ghost"}`} onClick={() => setShowJson(s => !s)} aria-pressed={showJson}>
          JSON
        </button>
      </header>

      {error && <div role="alert" className="alert alert-error m-4">{error}. Is the server running?</div>}

      {issues.length > 0 && (
        <div role="alert" className="alert alert-error mx-4 mt-2 flex-col items-start gap-1 text-sm">
          {issues.map(i => {
            const target = resolveTarget(draft.flow, i)
            const text = <><code>{i.path || "(root)"}</code> {i.message}</>

            return target
              ? <button key={i.path + i.message} type="button" className="link text-left" onClick={() => {
                  setSelection(target)
                  setPicked({
                    nodes: new Set(target.kind === "node" ? [target.id] : []),
                    edges: new Set(target.kind === "edge" ? [target.id] : []),
                  })
                }}>{text}</button>
              : <span key={i.path + i.message}>{text}</span>
          })}
        </div>
      )}

      {entry && !entry.ok && (
        <div role="alert" className="alert alert-warning m-4 flex-col items-start">
          {entry.issues.map(i => <span key={i.path + i.message}><code>{i.path || "(root)"}</code> {i.message}</span>)}
        </div>
      )}

      <main className="drawer min-h-0 flex-1 lg:drawer-open">
        <input id="palette" type="checkbox" className="drawer-toggle" />
        <div className="drawer-content flex min-h-0">
          {base && (
            <div ref={canvas} className="relative flex-1" onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = "move" }} onDrop={onDrop}>
              <ReactFlow
                key={base.id + base.version}
                nodes={view.nodes}
                edges={view.edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                onDelete={onDelete}
                onNodeDragStop={draft.endGroup}
                isValidConnection={isValidConnection}
                deleteKeyCode={["Delete", "Backspace"]}
                forceColorMode="dark"
                // On an empty Flow, fitView would zoom onto the first node dropped.
                fitView={base.nodes.length > 0}
                // React Flow stops at 0.5, too close for a long Flow such as fl0-ticket-to-pr to fit beside the inspector.
                minZoom={0.2}
                onNodeClick={(_, n) => setSelection({ kind: "node", id: n.id })}
                onEdgeClick={(_, e) => setSelection({ kind: "edge", id: e.id })}
                onPaneClick={() => setSelection(undefined)}
              >
                <Background variant={BackgroundVariant.Dots} gap={18} />
                <Controls />
                <MiniMap pannable zoomable />
              </ReactFlow>
              {draft.flow.nodes.length === 0 && (
                <p className="pointer-events-none absolute inset-0 grid place-items-center text-base-content/50">
                  Drag a trigger from the palette to start.
                </p>
              )}
            </div>
          )}
          {/* A field losing focus ends its undo step, so the next edit there is a step of its own. */}
          {base && <div className="contents" onBlur={draft.endGroup}><Inspector flow={draft.flow} issues={issues} selection={selection} flowIds={list.map(f => f.id)} updateFlow={draft.updateFlow} updateNode={draft.updateNode} updateEdge={draft.updateEdge} onSelect={setSelection} onClose={() => setSelection(undefined)} /></div>}
          {showJson && (
            <aside className="w-96 shrink-0 overflow-auto border-l border-base-300 bg-base-200 p-4" aria-label="Draft JSON">
              {!validation.ok && (
                <ul className="mb-3 text-xs text-error">
                  {validation.issues.map(i => <li key={i.path + i.message}><code>{i.path || "(root)"}</code> {i.message}</li>)}
                </ul>
              )}
              <pre className="rounded-box bg-base-100 p-3 text-xs">{JSON.stringify(draft.flow, null, 2)}</pre>
            </aside>
          )}
        </div>
        <div className="drawer-side z-10 lg:h-full">
          <label htmlFor="palette" className="drawer-overlay" aria-label="Hide node palette" />
          <Palette onAdd={addInView} />
        </div>
      </main>
    </div>
  )
}

// A stable empty Flow for before anything loads, so the draft isn't restarted every render.
const EMPTY = emptyFlow()

function toggled(ids: Set<string>, changes: [string, boolean][]): Set<string> {
  const next = new Set(ids)
  for (const [id, on] of changes) {
    if (on) next.add(id)
    else next.delete(id)
  }

  return next
}
