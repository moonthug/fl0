import {
  Background, BackgroundVariant, Controls, MiniMap, ReactFlow, useReactFlow,
  type Connection, type Dimensions, type EdgeChangeset, type NodeChangeset, type OnDelete,
} from "@xyflow/react"
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react"
import { Eye, RotateCcw, Sparkles } from "lucide-react"
import { Flow as FlowSchema, RUN_SOURCE, validateFlow, type Flow, type NodeType } from "@fl0/graph"
import { FlowSuggestPanel, type SuggestTarget } from "../components/FlowSuggestPanel.tsx"
import { Inspector, type Selection } from "../components/Inspector.tsx"
import { NODE_DRAG_TYPE, Palette } from "../components/Palette.tsx"
import { VersionsView } from "../components/VersionsView.tsx"
import { SaveButton } from "../components/SaveButton.tsx"
import { StartRunButton, startBlock } from "../components/StartRunButton.tsx"
import { RestoredBadge } from "../components/RestoredBadge.tsx"
import { SaveAsNewFlowDialog } from "../components/SaveAsNewFlowDialog.tsx"
import type { VersionActions } from "../components/VersionsPanel.tsx"
import type { VersionRef } from "../lib/versions.ts"
import { api, type FlowEntry, type FlowSummary } from "../lib/api.ts"
import { emptyFlow, newEdge, newNode, placeNodes, uniqueId, useFlowDraft, type FlowDraft, type FlowPatch } from "../lib/draft.ts"
import { issueTargets, markedIssues, resolveTarget } from "../lib/issues.ts"
import { altHeld as altHeldAfter, dropPosition, GRID, loadSnap, saveSnap, snapping } from "../lib/grid.ts"
import { loadLastFlow, saveLastFlow } from "../lib/lastFlow.ts"
import { estimatedSize, layoutFlow } from "../lib/layout.ts"
import { SELECTED_ARROW, toFlow, type CanvasNode } from "../lib/toFlow.ts"
import { useCatalog } from "../lib/catalog.ts"
import { useFlowSuggest } from "../lib/useFlowSuggest.ts"
import { typeColor } from "../lib/minimap.ts"
import { useZoomBand } from "../lib/zoom.ts"
import { BendEdge, EdgeEditingContext, SmoothBendableEdge, type EdgeEditing } from "../edges/BendEdge.tsx"
import { LoopEdge } from "../edges/LoopEdge.tsx"
import { RunEdge } from "../edges/RunEdge.tsx"
import { NodeCard } from "../nodes/NodeCard.tsx"
import { RunMarker } from "../nodes/RunMarker.tsx"

const nodeTypes = { step: NodeCard, run: RunMarker }
// smoothstep replaces React Flow's own, drawn the same, so a selected edge offers a ◦ to add its first bend.
const edgeTypes = { loop: LoopEdge, bend: BendEdge, run: RunEdge, smoothstep: SmoothBendableEdge }


// Half a NodeCard, so a dropped node lands centred on the pointer.
const DROP_OFFSET = { x: 96, y: 36 }

// The editor: one Flow's draft on the canvas, with the palette and the inspector. nav is the header's folder badge and tabs, which the app shell owns.
export function EditorPage({ flowId, onFlow, nav }: { flowId?: string; onFlow(flowId: string | undefined): void; nav: ReactNode }) {
  const [list, setList] = useState<FlowSummary[]>([])
  // The old version being saved as a new Flow, with its graph, while the dialog is open.
  const [copying, setCopying] = useState<{ fromId: string; ref: VersionRef; flow: Flow }>()
  const [currentId, setCurrentId] = useState<string>()
  // What load last asked for, read by effects that must not rerun when it changes.
  const current = useRef<string | undefined>(undefined)
  // Counts version fetches, so a slower reply to an earlier click is dropped.
  const versionRequest = useRef(0)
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
  // The open Flow drawn to edit, or its saved versions compared.
  const [tab, setTab] = useState<"canvas" | "versions">("canvas")
  const [error, setError] = useState<string>()
  const canvas = useRef<HTMLDivElement>(null)
  // Each canvas tells app.css how far out it is zoomed, without re-rendering a Node.
  const zoom = useZoomBand()
  const previewZoom = useZoomBand()
  const { screenToFlowPosition, setViewport, fitView } = useReactFlow()

  const draft = useFlowDraft(base ?? EMPTY)
  const outputs = useCatalog()
  const validation = useMemo(() => validateFlow(draft.flow, { outputs }), [draft.flow, outputs])
  const issues = validation.ok ? [] : validation.issues
  // Marked on the canvas and in the inspector, though only errors block a save.
  const marked = useMemo(() => markedIssues(validation), [validation])
  const [tidying, setTidying] = useState(false)
  // Set by Tidy; the fit waits for the effect after the new positions render, as fitting sooner frames the old layout.
  const fitAfterTidy = useRef(false)

  // The ✨ panel, and whether what it makes replaces the open Flow or starts a new one.
  const [suggesting, setSuggesting] = useState(false)
  const [target, setTarget] = useState<SuggestTarget>("new")
  // Changing is offered for a saved Flow, or a new one with something drawn on it.
  const canChange = currentId !== undefined || draft.flow.nodes.length > 0
  const suggestTarget = canChange ? target : "new"
  const suggest = useFlowSuggest(suggesting && suggestTarget === "change" ? draft.flow : undefined)
  const proposal = suggest.state.proposal
  // The proposal tidied, as the canvas previews it and as Accept puts it in the draft.
  const [preview, setPreview] = useState<Flow>()
  // Sizes the preview's nodes drew at, so a second layout leaves room for long labels and outcomes.
  const [previewSizes, setPreviewSizes] = useState<Map<string, Dimensions>>(new Map())
  const fitPreview = useRef(false)
  // A proposal accepted as a new Flow, put in the draft once the new draft has started from its empty base.
  const acceptInto = useRef<{ base: Flow; flow: Flow }>(undefined)

  useEffect(() => setPreviewSizes(new Map()), [proposal])

  useEffect(() => {
    if (!proposal) return setPreview(undefined)
    let gone = false
    layoutFlow(proposal.flow, n => previewSizes.get(n.id) ?? estimatedSize(n))
      .then(positions => {
        if (gone) return
        fitPreview.current = true
        setPreview(placeNodes(proposal.flow, positions))
      })
      // A Flow ELK can't lay out still previews where Claude put it.
      .catch(() => { if (!gone) setPreview(proposal.flow) })

    return () => { gone = true }
  }, [proposal, previewSizes])

  useEffect(() => {
    if (!fitPreview.current) return
    fitPreview.current = false
    void fitView()
  }, [preview, fitView])

  function onPreviewChange(changes: NodeChangeset<CanvasNode>) {
    const sized = changes.toArray().flatMap(c => (c.type === "dimensions" && c.dimensions ? [[c.id, c.dimensions] as const] : []))
    // Only a size that changed lays the preview out again, so the layout settles after one more pass.
    const changed = sized.filter(([id, d]) => previewSizes.get(id)?.width !== d.width || previewSizes.get(id)?.height !== d.height)
    if (changed.length) setPreviewSizes(m => new Map([...m, ...changed]))
  }

  useEffect(() => {
    const pending = acceptInto.current
    if (!pending || pending.base !== base) return
    acceptInto.current = undefined
    replaceDraft(draft, pending.flow)
  }, [base])

  function acceptProposal() {
    const flow = preview ?? proposal?.flow
    if (!flow) return
    suggest.clearProposal()
    // The draft's canvas comes back with the accepted Flow, framed as after Tidy.
    fitAfterTidy.current = true
    // Saved again, the Flow keeps the file it came from, so a change is never saved as a copy.
    if (suggestTarget === "change") return replaceDraft(draft, { ...flow, id: draft.flow.id, version: draft.flow.version })
    const fresh = newFlow()
    acceptInto.current = { base: fresh, flow: { ...flow, id: uniqueId(flow.id, list.map(f => f.id)), version: 0 } }
    // What comes next refines the Flow just accepted.
    setTarget("change")
  }

  function closeSuggest() {
    suggest.stop()
    suggest.clearProposal()
    setSuggesting(false)
  }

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
    // Opening a Flow writes the URL, which must not happen once the page has been left for Runs.
    let left = false

    api.flows()
      .then(flows => {
        if (left) return
        setList(flows)
        // A Flow named in the URL is already loading; otherwise the last one open does, or the first.
        const last = loadLastFlow()
        const next = flows.find(f => f.id === last) ?? flows[0]
        if (!current.current && next) load(next.id)
      })
      .catch(err => setError(String(err)))

    return () => { left = true }
  }, [])

  // Only when the URL changes (a link, back or forward): the picker's own change reaches flowId a tick after currentId.
  useEffect(() => {
    if (flowId && flowId !== current.current) load(flowId)
    else if (!flowId && current.current) onFlow(current.current)
  }, [flowId])

  function show(id: string | undefined) {
    current.current = id
    setCurrentId(id)
    if (id) saveLastFlow(id)
    onFlow(id)
  }

  // Both fetch the old graph first, so nothing changes until it has loaded. Only the latest request for the Flow still open
  // is acted on, and a graph that no longer reads as a Flow is reported rather than put in the draft.
  function fetchVersion(ref: VersionRef, then: (id: string, found: { flow: Flow; ref: VersionRef }) => void) {
    const id = currentId
    if (!id) return
    const request = ++versionRequest.current
    api.version(id, ref.version, ref.hash)
      .then(found => {
        if (request !== versionRequest.current || current.current !== id) return
        const parsed = FlowSchema.safeParse(found.flow)
        if (!parsed.success) return setError(`v${found.version} of ${id} no longer reads as a Flow, so it can't be opened`)
        then(id, { flow: parsed.data, ref: { version: found.version, hash: found.hash } })
      })
      .catch(err => setError(String(err)))
  }
  const versionActions: VersionActions = {
    openAsDraft: ref => fetchVersion(ref, (_, found) => {
      draft.openAsDraft(found.flow, found.ref)
      setTab("canvas")
    }),
    // The hash the server answered with, so the copy is the graph the dialog previewed.
    saveAsNew: ref => fetchVersion(ref, (id, found) => setCopying({ fromId: id, ...found })),
  }

  function copied(id: string) {
    setCopying(undefined)
    api.flows().then(setList).catch(err => setError(String(err)))
    load(id)
  }

  function load(id: string) {
    show(id)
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
    show(flow.id)
    api.flows().then(setList).catch(err => setError(String(err)))
  }

  function start(flow: Flow) {
    // A proposal made against the Flow that was open is dropped with it.
    suggest.clearProposal()
    setBase(flow)
    setSelection(undefined)
    setPicked({ nodes: new Set(), edges: new Set() })
  }

  function newFlow() {
    const flow = emptyFlow(list.map(f => f.id))
    // A new Flow has no versions, and saving it shouldn't jump to them.
    setTab("canvas")
    show(undefined)
    setEntry(undefined)
    start(flow)
    // fitView has nothing to fit on an empty Flow, so the last Flow's zoom would carry over.
    void setViewport({ x: 0, y: 0, zoom: 1 })

    return flow
  }

  const editing = useMemo<EdgeEditing>(
    () => ({ snapOn, setPoints: draft.setEdgePoints, endGroup: draft.endGroup }),
    [snapOn, draft.setEdgePoints, draft.endGroup],
  )

  const view = useMemo(() => {
    const { nodes, edges } = toFlow(draft.flow, issueTargets(draft.flow, marked), n => measured.get(n.id) ?? estimatedSize(n))

    return {
      nodes: nodes.map((n): CanvasNode => ({ ...n, selected: picked.nodes.has(n.id), measured: measured.get(n.id) })),
      edges: edges.map(e => (picked.edges.has(e.id) ? { ...e, selected: true, markerEnd: SELECTED_ARROW } : e)),
    }
  }, [draft.flow, marked, picked, measured])

  const previewView = useMemo(() => {
    if (!preview || !proposal) return undefined
    const { nodes, edges } = toFlow(preview, issueTargets(preview, proposal.issues), n => previewSizes.get(n.id) ?? estimatedSize(n))

    return { nodes: nodes.map((n): CanvasNode => ({ ...n, measured: previewSizes.get(n.id) })), edges }
  }, [preview, proposal, previewSizes])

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
        {nav}
        <select className="select select-sm w-56 min-w-32 shrink" value={currentId ?? ""} onChange={e => load(e.target.value)} aria-label="Flow">
          {!currentId && <option value="" disabled>{draft.flow.name}</option>}
          {list.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <div role="group" aria-label="View" className="join">
          <button type="button" className={tab === "canvas" ? "join-item btn btn-sm btn-active" : "join-item btn btn-sm btn-ghost"} aria-pressed={tab === "canvas"} onClick={() => setTab("canvas")}>Canvas</button>
          <button type="button" className={tab === "versions" ? "join-item btn btn-sm btn-active" : "join-item btn btn-sm btn-ghost"} aria-pressed={tab === "versions"} disabled={!currentId} onClick={() => setTab("versions")}>Versions</button>
        </div>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => newFlow()}>New Flow</button>
        <button
          type="button"
          className={`btn btn-sm ${suggesting ? "btn-soft btn-primary" : "btn-ghost"}`}
          onClick={() => (suggesting ? closeSuggest() : setSuggesting(true))}
          aria-pressed={suggesting}
          title="Generate a Flow"
        >
          {/* Hidden on a restored draft, so the restored badge and the note input fit the header at 1600px. */}
          <Sparkles size={14} aria-hidden /><span className={draft.restoredFrom ? "sr-only" : undefined}>Generate</span>
        </button>
        <SaveButton flow={draft.flow} dirty={draft.dirty} issues={issues.length} onSaved={onSaved} restoredFrom={draft.restoredFrom} />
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
        {/* A restored draft is unsaved by definition, so its badge takes the unsaved one's place; it keeps its text whole, and the Generate label gives way to make room. */}
        {draft.restoredFrom
          ? <RestoredBadge version={draft.restoredFrom.version} />
          : draft.dirty && <span className="badge badge-warning">unsaved</span>}
        <span className="flex-1" />
        <StartRunButton flow={draft.flow} outputs={outputs} blocked={startBlock({ issues: issues.length, dirty: draft.dirty })} />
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

      {draft.restoredFrom && tab === "canvas" && (
        <div role="status" className="alert alert-info alert-soft mx-4 mt-2 text-sm">
          <RotateCcw size={14} aria-hidden />
          <span className="flex-1">v{draft.restoredFrom.version}'s graph is in the draft. Nothing is written until you save: Save makes <b>v{draft.flow.version + 1}</b>, recorded as restored from v{draft.restoredFrom.version}.</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={draft.discardRestore}>Discard</button>
        </div>
      )}

      {copying && <SaveAsNewFlowDialog fromId={copying.fromId} version={copying.ref} flow={copying.flow} taken={list.map(f => f.id)} onClose={() => setCopying(undefined)} onSaved={copied} />}

      {tab === "versions" && currentId && <main className="flex min-h-0 flex-1"><VersionsView key={currentId} flowId={currentId} actions={versionActions} /></main>}
      <main className={tab === "versions" && currentId ? "hidden" : "drawer min-h-0 flex-1 lg:drawer-open"}>
        <input id="palette" type="checkbox" className="drawer-toggle" />
        <div className="drawer-content flex min-h-0">
          {base && previewView && (
            <div className="relative flex-1 outline-2 -outline-offset-2 outline-dashed outline-primary/60" aria-label="Preview of the generated Flow">
              <ReactFlow
                key={`preview:${preview!.id}:${preview!.nodes.length}`}
                nodes={previewView.nodes}
                edges={previewView.edges}
                onNodesChange={onPreviewChange}
                ref={previewZoom.ref}
                onInit={previewZoom.onInit}
                onMove={previewZoom.onMove}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                forceColorMode="dark"
                fitView
                minZoom={0.2}
              >
                <Controls showInteractive={false} />
              </ReactFlow>
              <span className="badge badge-primary pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 gap-1 shadow">
                <Eye size={12} aria-hidden />Preview
              </span>
            </div>
          )}
          {base && !previewView && (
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
                ref={zoom.ref}
                onInit={zoom.onInit}
                onMove={zoom.onMove}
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
                <MiniMap pannable zoomable nodeColor={typeColor} nodeStrokeWidth={0} nodeBorderRadius={4} />
              </ReactFlow>
              </EdgeEditingContext.Provider>
              {draft.flow.nodes.length === 0 && (
                <p className="pointer-events-none absolute inset-0 grid place-items-center text-base-content/50">
                  Drag a trigger from the palette to start.
                </p>
              )}
            </div>
          )}
          {/* A field losing focus ends its undo step, so the next edit there is a step of its own. */}
          {suggesting && (
            <FlowSuggestPanel
              suggest={suggest}
              target={suggestTarget}
              onTarget={canChange ? setTarget : undefined}
              current={draft.flow.name}
              onAccept={acceptProposal}
              onDiscard={suggest.clearProposal}
              onClose={closeSuggest}
            />
          )}
          {base && !suggesting && <div className="contents" onBlur={draft.endGroup}><Inspector flow={draft.flow} issues={marked} selection={selection} flowIds={list.map(f => f.id)} restoredFrom={draft.restoredFrom} updateFlow={draft.updateFlow} updateNode={draft.updateNode} updateEdge={draft.updateEdge} onSelect={setSelection} onClose={() => setSelection(undefined)} /></div>}
          {showJson && (
            <aside className="w-[28rem] shrink-0 overflow-auto border-l border-base-300 bg-base-200 p-4" aria-label="Draft JSON">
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

// The whole Flow in one undo step. The draft has no op for this, so updateFlow carries nodes and edges with the Flow's own fields,
// and endGroup keeps a later edit from joining the step.
function replaceDraft(draft: FlowDraft, flow: Flow) {
  const { id, name, policy, workspace, nodes, edges } = flow
  draft.updateFlow({ id, name, policy, workspace, nodes, edges } as FlowPatch)
  draft.endGroup()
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
