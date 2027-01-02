import {
  Background, BackgroundVariant, Controls, MiniMap, ReactFlow, useReactFlow,
  type Connection, type Dimensions, type EdgeChangeset, type NodeChangeset, type OnDelete,
} from "@xyflow/react"
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react"
import { Eye, Plus, RotateCcw } from "lucide-react"
import { Flow as FlowSchema, RUN_SOURCE, validateFlow, type Flow, type FlowNode, type FlowNote, type NodeType } from "@fl0/graph"
import { CanvasTools } from "../components/CanvasTools.tsx"
import { DraftStatus } from "../components/DraftStatus.tsx"
import { FlowSelect } from "../components/FlowSelect.tsx"
import { FlowSuggestPanel, type SuggestTarget } from "../components/FlowSuggestPanel.tsx"
import { Inspector, type Selection } from "../components/Inspector.tsx"
import { NODE_DRAG_TYPE, NOTE_DRAG_TYPE, Palette } from "../components/Palette.tsx"
import { OffscreenNames } from "../components/OffscreenNames.tsx"
import { PageHeader } from "../components/PageHeader.tsx"
import { VersionsView } from "../components/VersionsView.tsx"
import { ViewTabs } from "../components/ViewTabs.tsx"
import { SaveButton } from "../components/SaveButton.tsx"
import { IssueText } from "../components/IssueText.tsx"
import { StartRunButton, startBlock } from "../components/StartRunButton.tsx"
import { SubflowMark } from "../components/SubflowMark.tsx"
import { SaveAsNewFlowDialog } from "../components/SaveAsNewFlowDialog.tsx"
import type { VersionActions } from "../components/VersionsPanel.tsx"
import type { VersionRef } from "../lib/versions.ts"
import { ResumingProvider } from "../lib/resuming.tsx"
import { api, type FlowEntry, type FlowSummary } from "../lib/api.ts"
import { draftNode, emptyFlow, newEdge, newNode, newNote, NOTE_SIZE, takeLayout, uniqueId, useFlowDraft, type FlowDraft, type FlowPatch } from "../lib/draft.ts"
import { issueTargets, markedIssues, resolveTarget } from "../lib/issues.ts"
import { childFlows } from "../lib/subflowOutputs.ts"
import { altHeld as altHeldAfter, dropPosition, GRID, loadSnap, saveSnap, snapping } from "../lib/grid.ts"
import { loadLastFlow, saveLastFlow } from "../lib/lastFlow.ts"
import { estimatedSize } from "../lib/layout.ts"
import { tidyFlow } from "../lib/tidy.ts"
import { noteIdOf, noteNodeId, OUTPUTS_ID, outputsCard, SELECTED_ARROW, toFlow, type CanvasNode } from "../lib/toFlow.ts"
import { useCatalog } from "../lib/catalog.ts"
import { useFlowSuggest } from "../lib/useFlowSuggest.ts"
import { typeColor } from "../lib/minimap.ts"
import { useZoomBand } from "../lib/zoom.ts"
import { BendEdge, EdgeEditingContext, SmoothBendableEdge, type EdgeEditing } from "../edges/BendEdge.tsx"
import { LoopEdge } from "../edges/LoopEdge.tsx"
import { RunEdge } from "../edges/RunEdge.tsx"
import { middleOf, nodeSize, rise } from "../nodes/shapes.ts"
import { NodeCard } from "../nodes/NodeCard.tsx"
import { NoteCard, NoteEditingContext, type NoteEditing } from "../nodes/NoteCard.tsx"
import { OutputsCard } from "../nodes/OutputsCard.tsx"
import { RunMarker } from "../nodes/RunMarker.tsx"

const nodeTypes = { step: NodeCard, run: RunMarker, outputs: OutputsCard, note: NoteCard }
// smoothstep replaces React Flow's own, drawn the same, so a selected edge offers a bar on each stretch to move it.
const edgeTypes = { loop: LoopEdge, bend: BendEdge, run: RunEdge, smoothstep: SmoothBendableEdge }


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
  // A Node, an Edge or the whole Flow; nothing selected closes the inspector.
  const [selection, setSelection] = useState<Selection | "flow">()
  const [picked, setPicked] = useState<{ nodes: Set<string>; edges: Set<string> }>(NONE_PICKED)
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
  // The Subflows its subflow Nodes run, so a required input left out is an issue here as it is when the server saves.
  const children = useMemo(() => childFlows(list), [list])
  const validation = useMemo(() => validateFlow(draft.flow, { outputs, flows: children }), [draft.flow, outputs, children])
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
    tidyFlow(proposal.flow, n => previewSizes.get(n.id) ?? estimatedSize(n))
      .then(tidied => {
        if (gone) return
        fitPreview.current = true
        setPreview(tidied)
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
    setSelection("flow")
    setPicked(NONE_PICKED)
  }

  function closeInspector() {
    setSelection(undefined)
    setPicked(NONE_PICKED)
  }

  function newFlow(kind: "flow" | "subflow" = "flow") {
    const flow = emptyFlow(list.map(f => f.id), kind)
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

  // A note's text session is one undo step, as an Inspector field's is.
  const noteEditing = useMemo<NoteEditing>(
    () => ({ setText: (id, text) => draft.updateNote(id, { text }, "text"), endEdit: draft.endGroup }),
    [draft.updateNote, draft.endGroup],
  )

  const view = useMemo(() => {
    const sizeOf = (n: FlowNode) => measured.get(n.id) ?? estimatedSize(n)
    const { nodes, edges } = toFlow(draft.flow, issueTargets(draft.flow, marked), sizeOf)
    // Display only: the Outputs card is never a node of the Flow, so no edit reaches the draft through it.
    const outputs = outputsCard(draft.flow, sizeOf)

    return {
      // The card gets its measured size too, or the canvas hides it again each time this view is rebuilt.
      nodes: [...nodes, ...(outputs ? [outputs] : [])].map((n): CanvasNode => ({ ...n, selected: picked.nodes.has(n.id), measured: measured.get(n.id) })),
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
    // A resize from the left or top moves the note too, so each note's changes are put together before they reach the draft.
    type NoteMove = { position?: { x: number; y: number }; size?: { width: number; height: number }; resizing: boolean; dragging: boolean }
    const moves = new Map<string, NoteMove>()
    const moveOf = (id: string) => {
      if (!moves.has(id)) moves.set(id, { resizing: false, dragging: false })
      return moves.get(id)!
    }
    let resized = false

    for (const c of changes.toArray()) {
      const noteId = noteIdOf(c.id)
      if (noteId !== undefined && c.type === "position" && c.position) {
        const move = moveOf(noteId)
        move.position = c.position
        move.dragging ||= Boolean(c.dragging)
      }
      else if (noteId !== undefined && c.type === "dimensions" && c.dimensions && "resizing" in c && c.resizing !== undefined) {
        const move = moveOf(noteId)
        move.size = c.dimensions
        move.resizing = true
        if (!c.resizing) resized = true
      }
      else if (c.type === "position" && c.position) {
        const node = draft.flow.nodes.find(n => n.id === c.id)
        // The canvas moves the Node as drawn; its saved y is lower by what a long name adds above it.
        const { x, y } = dropPosition({ x: c.position.x, y: c.position.y + (node ? rise(node) : 0) }, snapNow)
        draft.moveNode(c.id, x, y, c.dragging)
      }
      else if (c.type === "select") select.push([c.id, c.selected])
      else if (c.type === "dimensions" && c.dimensions) sized.push([c.id, c.dimensions])
    }

    for (const [id, move] of moves) {
      const note = draft.flow.notes?.find(n => n.id === id)
      if (!note) continue
      draft.updateNote(id, noteBox(note, move, snapNow), move.dragging || move.resizing ? "drag" : undefined)
    }
    if (resized) draft.endGroup()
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
    const taken = source === RUN_SOURCE ? draft.flow.edges.some(e => e.from.node === RUN_SOURCE) : draft.flow.edges.some(e => e.from.node === source && e.to.node === target)

    return source !== target && target !== RUN_SOURCE && into?.type !== "trigger" && !taken
  }

  const onDelete: OnDelete = ({ nodes, edges }) => {
    const notes = nodes.flatMap(n => noteIdOf(n.id) ?? [])
    draft.remove(nodes.map(n => n.id).filter(id => noteIdOf(id) === undefined), edges.map(e => e.id), notes)
  }

  // Measured sizes where the canvas has drawn the node, so the layout leaves room for long labels and skills.
  async function tidy() {
    setTidying(true)
    try {
      const tidied = await tidyFlow(draft.flow, n => measured.get(n.id) ?? estimatedSize(n))
      // An already tidy Flow doesn't change, so no render follows to fit after.
      if (takeLayout(draft.flow, tidied) === draft.flow) return void fitView({ duration: 300 })
      fitAfterTidy.current = true
      draft.takeLayout(tidied)
    } catch (err) {
      setError(String(err))
    } finally {
      setTidying(false)
    }
  }

  function toggleSnap() {
    setSnapOn(!snapOn)
    saveSnap(!snapOn)
  }

  function onConnect({ source, target, sourceHandle }: Connection) {
    draft.connect(newEdge(draft.flow, source, target, sourceHandle))
  }

  function addAt(type: NodeType, screen: { x: number; y: number }) {
    const at = screenToFlowPosition(screen)
    // Centred on the pointer.
    const { width } = nodeSize(draftNode(type))
    const { x, y } = dropPosition({ x: at.x - width / 2, y: at.y - middleOf(type) }, snapNow)
    const node = newNode(draft.flow, type, x, y)
    draft.addNode(node)
    setSelection({ kind: "node", id: node.id })
  }

  // Centred on the point, and selected, so the Inspector offers its colours.
  function addNoteAt(screen: { x: number; y: number }) {
    const at = screenToFlowPosition(screen)
    const { x, y } = dropPosition({ x: at.x - NOTE_SIZE.width / 2, y: at.y - NOTE_SIZE.height / 2 }, snapNow)
    const note = newNote(draft.flow, x, y)
    draft.addNote(note)
    setSelection({ kind: "note", id: note.id })
    setPicked({ nodes: new Set([noteNodeId(note.id)]), edges: new Set() })
  }

  function addNoteInView() {
    const box = canvas.current?.getBoundingClientRect()
    if (!box) return
    addNoteAt({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
  }

  function onDrop(e: DragEvent) {
    if (e.dataTransfer.getData(NOTE_DRAG_TYPE)) {
      e.preventDefault()
      return addNoteAt({ x: e.clientX, y: e.clientY })
    }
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
    <ResumingProvider flows={list}>
    <div className="flex h-screen flex-col">
      <PageHeader
        nav={nav}
        end={(
          <>
            <DraftStatus issues={issues.length} dirty={draft.dirty} version={draft.flow.version} restoredFrom={draft.restoredFrom} />
            <SaveButton flow={draft.flow} dirty={draft.dirty} issues={issues.length} onSaved={onSaved} restoredFrom={draft.restoredFrom} />
            <StartRunButton flow={draft.flow} outputs={outputs} blocked={startBlock({ issues: issues.length, dirty: draft.dirty })} />
          </>
        )}
      >
        <label htmlFor="palette" className="btn btn-ghost btn-sm btn-square lg:hidden" aria-label="Show node palette">☰</label>
        <div className="w-56 min-w-32 shrink"><FlowSelect flows={list} value={currentId} unsaved={draft.flow.name} onChange={load} /></div>
        {draft.flow.kind === "subflow" && (
          <span data-subflow-badge className="badge badge-sm gap-1 border-node-subflow/50 bg-node-subflow/15"><SubflowMark className="size-3.5" />Subflow</span>
        )}
        <div data-new-menu className="dropdown">
          <button type="button" className="btn btn-ghost btn-sm btn-square" aria-label="New" title="New Flow or Subflow"><Plus size={16} aria-hidden /></button>
          <ul tabIndex={-1} className="dropdown-content menu z-20 w-60 rounded-box bg-base-100 p-1 shadow">
            <li><button type="button" aria-label="New Flow" onClick={e => { e.currentTarget.blur(); newFlow() }}>Flow</button></li>
            <li><button type="button" aria-label="New Subflow" onClick={e => { e.currentTarget.blur(); newFlow("subflow") }}><SubflowMark />Subflow</button></li>
          </ul>
        </div>
      </PageHeader>

      <ViewTabs<"canvas" | "versions">
        tabs={[{ id: "canvas", label: "Canvas", key: "C" }, { id: "versions", label: "Versions", key: "V", disabled: !currentId }]}
        tab={tab}
        onTab={setTab}
        end={tab === "canvas" && (
          <CanvasTools
            undo={draft.canUndo ? draft.undo : undefined}
            redo={draft.canRedo ? draft.redo : undefined}
            snap={snapOn}
            onSnap={toggleSnap}
            tidy={base && !tidying && draft.flow.nodes.length > 0 ? tidy : undefined}
            tidying={tidying}
            generating={suggesting}
            onGenerate={() => (suggesting ? closeSuggest() : setSuggesting(true))}
            json={showJson}
            onJson={() => setShowJson(shown => !shown)}
          />
        )}
      />

      {error && <div role="alert" className="alert alert-error m-4">{error}. Is the server running?</div>}

      {issues.length > 0 && (
        <div role="alert" className="alert alert-error mx-4 mt-2 flex-col items-start gap-1 text-sm">
          {issues.map(i => {
            const target = resolveTarget(draft.flow, i)
            const text = <IssueText flow={draft.flow} issue={i} />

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
                <OffscreenNames />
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
              <NoteEditingContext.Provider value={noteEditing}>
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
                onNodeClick={(_, n) => setSelection(n.id === OUTPUTS_ID ? "flow" : noteIdOf(n.id) !== undefined ? { kind: "note", id: noteIdOf(n.id)! } : { kind: "node", id: n.id })}
                onEdgeClick={(_, e) => setSelection({ kind: "edge", id: e.id })}
                onPaneClick={() => setSelection("flow")}
              >
                {/* No dots with snapping off, so the canvas doesn't suggest a grid nodes won't land on. */}
                {snapOn && <Background variant={BackgroundVariant.Dots} gap={GRID} className="opacity-40" />}
                <OffscreenNames minimap />
                <Controls />
                <MiniMap pannable zoomable nodeColor={typeColor} nodeStrokeWidth={0} nodeBorderRadius={4} />
              </ReactFlow>
              </NoteEditingContext.Provider>
              </EdgeEditingContext.Provider>
              {draft.flow.nodes.length === 0 && !draft.flow.notes?.length && (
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
          {base && !suggesting && selection && <div className="contents" onBlur={draft.endGroup}><Inspector flow={draft.flow} issues={marked} selection={selection === "flow" ? undefined : selection} flowIds={list.map(f => f.id)} flows={list} restoredFrom={draft.restoredFrom} updateFlow={draft.updateFlow} updateNode={draft.updateNode} updateEdge={draft.updateEdge} updateNote={draft.updateNote} onSelect={setSelection} onClose={closeInspector} /></div>}
          {showJson && (
            <aside className="w-[28rem] shrink-0 overflow-auto border-l border-base-300 bg-base-200 p-4" aria-label="Draft JSON">
              {!validation.ok && (
                <ul className="mb-3 text-xs text-error">
                  {validation.issues.map(i => <li key={i.path + i.message}><IssueText flow={draft.flow} issue={i} /></li>)}
                </ul>
              )}
              <pre className="rounded-box bg-base-100 p-3 text-xs">{JSON.stringify(draft.flow, null, 2)}</pre>
            </aside>
          )}
        </div>
        <div className="drawer-side z-10 lg:h-full">
          <label htmlFor="palette" className="drawer-overlay" aria-label="Hide node palette" />
          <Palette onAdd={addInView} onAddNote={addNoteInView} />
        </div>
      </main>
    </div>
    </ResumingProvider>
  )
}

// The whole Flow in one undo step. The draft has no op for this, so updateFlow carries nodes and edges with the Flow's own fields,
// and endGroup keeps a later edit from joining the step.
function replaceDraft(draft: FlowDraft, flow: Flow) {
  const { id, name, policy, workspace, nodes, edges, notes } = flow
  draft.updateFlow({ id, name, policy, workspace, nodes, edges, notes } as FlowPatch)
  draft.endGroup()
}

// A stable empty Flow for before anything loads, so the draft isn't restarted every render.
const EMPTY = emptyFlow()

const NONE_PICKED = { nodes: new Set<string>(), edges: new Set<string>() }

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

// A drag snaps like a Node's; a resize keeps the edge opposite the one moved where it was, so its origin isn't snapped.
// A drag or resize joins the gesture's one step, shared with the Nodes it moves and ended by onNodeDragStop or the resize's end; an arrow-key nudge is a step of its own.
function noteBox(note: FlowNote, move: { position?: { x: number; y: number }; size?: { width: number; height: number }; resizing: boolean }, snapOn: boolean) {
  const at = move.position ?? note
  if (!move.resizing) return { ...dropPosition(at, snapOn), width: note.width, height: note.height }
  const size = move.size ?? note
  const x = Math.round(at.x)
  const y = Math.round(at.y)

  return { x, y, width: Math.round(at.x + size.width) - x, height: Math.round(at.y + size.height) - y }
}

function toggled(ids: Set<string>, changes: [string, boolean][]): Set<string> {
  const next = new Set(ids)
  for (const [id, on] of changes) {
    if (on) next.add(id)
    else next.delete(id)
  }

  return next
}
