import {
  Background, BackgroundVariant, Controls, MarkerType, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow,
  type Connection, type Dimensions, type EdgeChangeset, type NodeChangeset, type OnDelete,
} from "@xyflow/react"
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react"
import { RUN_SOURCE, validateFlow, type Flow, type NodeType } from "@fl0/graph"
import { HumanQuestions } from "./components/HumanQuestions.tsx"
import { Inspector } from "./components/Inspector.tsx"
import { NODE_DRAG_TYPE, Palette } from "./components/Palette.tsx"
import { RunPanel } from "./components/RunPanel.tsx"
import { SaveButton } from "./components/SaveButton.tsx"
import { api, type FlowEntry, type FlowSummary } from "./lib/api.ts"
import { emptyFlow, newEdge, newNode, placeNodes, useFlowDraft } from "./lib/draft.ts"
import { issueTargets, markedIssues, resolveTarget } from "./lib/issues.ts"
import { altHeld as altHeldAfter, dropPosition, GRID, loadSnap, saveSnap, snapping } from "./lib/grid.ts"
import { estimatedSize, layoutFlow } from "./lib/layout.ts"
import { withRun } from "./lib/runOverlay.ts"
import { toFlow, type CanvasNode } from "./lib/toFlow.ts"
import { useRunOverlay } from "./lib/useRunOverlay.ts"
import { BendEdge, EdgeEditingContext, SmoothBendableEdge, type EdgeEditing } from "./edges/BendEdge.tsx"
import { LoopEdge } from "./edges/LoopEdge.tsx"
import { NodeCard } from "./nodes/NodeCard.tsx"
import { RunMarker } from "./nodes/RunMarker.tsx"

const nodeTypes = { step: NodeCard, run: RunMarker }
// smoothstep replaces React Flow's own, drawn the same, so a selected edge offers a ◦ to add its first bend.
const edgeTypes = { loop: LoopEdge, bend: BendEdge, smoothstep: SmoothBendableEdge }

// The theme's --color-primary: a marker's colour goes into its element id, so it can't be a CSS variable.
const SELECTED_MARKER = { type: MarkerType.ArrowClosed, color: "#8592ff" }

// Half a NodeCard, so a dropped node lands centred on the pointer.
const DROP_OFFSET = { x: 96, y: 36 }

export type Selection = { kind: "node" | "edge"; id: string }

export function App() {
  return (
    <ReactFlowProvider>
      <Editor />
      {/* Questions come from any run, whichever Flow the canvas shows. */}
      <HumanQuestions />
    </ReactFlowProvider>
  )
}

function Editor() {
  const [list, setList] = useState<FlowSummary[]>([])
  const [currentId, setCurrentId] = useState<string>()
  const [entry, setEntry] = useState<FlowEntry>()
  const [snapOn, setSnapOn] = useState(() => loadSnap())
  const altHeld = useAltHeld()
  const snapNow = snapping(snapOn, altHeld)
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
  const liveRun = useRunOverlay(currentId)
  // Hidden per Run, so the next Run shows again.
  const [hiddenRun, setHiddenRun] = useState<string>()
  const run = liveRun && liveRun.runId !== hiddenRun ? liveRun : undefined
  const validation = useMemo(() => validateFlow(draft.flow), [draft.flow])
  const issues = validation.ok ? [] : validation.issues
  // Marked on the canvas and in the inspector, though only errors block a save.
  const marked = useMemo(() => markedIssues(validation), [validation])
  const [tidying, setTidying] = useState(false)
  // Set by Tidy; the fit waits for the effect after the new positions render, as fitting sooner frames the old layout.
  const fitAfterTidy = useRef(false)

  useEffect(() => {
    if (!fitAfterTidy.current) return
    fitAfterTidy.current = false
    void fitView({ duration: 300 })
  }, [draft.flow, fitView])

  // The Run panel takes a column from the canvas as it opens or hides, so the Flow is fitted again once the canvas has its new width.
  const shownRun = run?.runId
  useEffect(() => {
    if (!base?.nodes.length) return
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => void fitView({ duration: 300 })) })
    return () => cancelAnimationFrame(frame)
  }, [shownRun])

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

  const editing = useMemo<EdgeEditing>(
    () => ({ snapOn, setPoints: draft.setEdgePoints, endGroup: draft.endGroup }),
    [snapOn, draft.setEdgePoints, draft.endGroup],
  )

  const view = useMemo(() => {
    const { nodes, edges } = toFlow(draft.flow, issueTargets(draft.flow, marked), n => measured.get(n.id) ?? estimatedSize(n))

    return withRun({
      nodes: nodes.map((n): CanvasNode => ({ ...n, selected: picked.nodes.has(n.id), measured: measured.get(n.id) })),
      edges: edges.map(e => (picked.edges.has(e.id) ? { ...e, selected: true, markerEnd: SELECTED_MARKER } : e)),
    }, run)
  }, [draft.flow, marked, picked, measured, run])

  function onNodesChange(changes: NodeChangeset<CanvasNode>) {
    const select: [string, boolean][] = []
    const sized: [string, Dimensions][] = []

    for (const c of changes.toArray()) {
      if (c.type === "position" && c.position) {
        const { x, y } = dropPosition(c.position, snapNow)
        draft.moveNode(c.id, x, y, c.dragging)
      }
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

  // The schema forbids edges into a trigger or the run marker, and more than one edge from the run; repeats and self-edges are never what a drag meant.
  function isValidConnection({ source, target }: { source: string; target: string }) {
    const into = draft.flow.nodes.find(n => n.id === target)
    const taken = source === RUN_SOURCE ? draft.flow.edges.some(e => e.from === RUN_SOURCE) : draft.flow.edges.some(e => e.from === source && e.to === target)

    return source !== target && target !== RUN_SOURCE && into?.type !== "trigger" && !taken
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

  function onConnect({ source, target, sourceHandle }: Connection) {
    draft.connect(newEdge(draft.flow, source, target, sourceHandle))
  }

  function addAt(type: NodeType, screen: { x: number; y: number }) {
    const at = screenToFlowPosition(screen)
    const { x, y } = dropPosition({ x: at.x - DROP_OFFSET.x, y: at.y - DROP_OFFSET.y }, snapNow)
    const node = newNode(draft.flow, type, x, y)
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
        <button
          type="button"
          // A primary tint when on and dimmed text when off, so the state reads at a glance; btn-active barely shows on the header.
          className={snapOn ? "btn btn-sm btn-soft btn-primary" : "btn btn-sm btn-ghost text-base-content/60"}
          onClick={() => {
            const next = !snapOn
            setSnapOn(next)
            saveSnap(next)
          }}
          aria-pressed={snapOn}
          title="Snap nodes to a 16px grid (hold Alt to place freely)"
        >
          Snap
        </button>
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
              <EdgeEditingContext.Provider value={editing}>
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
                // React Flow has no key to place freely, so holding Alt turns snapping off for the drag.
                snapToGrid={snapNow}
                snapGrid={[GRID, GRID]}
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
                {/* No dots with snapping off, so the canvas doesn't suggest a grid nodes won't land on. */}
                {snapOn && <Background variant={BackgroundVariant.Dots} gap={GRID} className="opacity-40" />}
                <Controls />
                <MiniMap pannable zoomable />
              </ReactFlow>
              </EdgeEditingContext.Provider>
              {draft.flow.nodes.length === 0 && (
                <p className="pointer-events-none absolute inset-0 grid place-items-center text-base-content/50">
                  Drag a trigger from the palette to start.
                </p>
              )}
            </div>
          )}
          {base && run && (
            <RunPanel
              overlay={run}
              labelOf={id => draft.flow.nodes.find(n => n.id === id)?.label ?? id}
              onClose={() => setHiddenRun(run.runId)}
            />
          )}
          {/* A field losing focus ends its undo step, so the next edit there is a step of its own. */}
          {base && <div className="contents" onBlur={draft.endGroup}><Inspector flow={draft.flow} issues={marked} selection={selection} flowIds={list.map(f => f.id)} updateFlow={draft.updateFlow} updateNode={draft.updateNode} updateEdge={draft.updateEdge} onSelect={setSelection} onClose={() => setSelection(undefined)} /></div>}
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

// Alt held anywhere in the window; reset on blur, since an Alt-Tab away never sends its keyup here.
function useAltHeld() {
  const [held, setHeld] = useState(false)

  useEffect(() => {
    const events = ["keydown", "keyup", "blur"] as const
    const on = (e: Event) => setHeld(h => altHeldAfter(h, { type: e.type, key: (e as KeyboardEvent).key }))
    for (const name of events) window.addEventListener(name, on)
    return () => { for (const name of events) window.removeEventListener(name, on) }
  }, [])

  return held
}

function toggled(ids: Set<string>, changes: [string, boolean][]): Set<string> {
  const next = new Set(ids)
  for (const [id, on] of changes) {
    if (on) next.add(id)
    else next.delete(id)
  }

  return next
}
