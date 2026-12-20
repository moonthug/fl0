import { Controls, MiniMap, ReactFlow, useReactFlow, type Dimensions, type NodeChangeset, type Viewport } from "@xyflow/react"
import { TriangleAlert, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { Flow, FlowNode } from "@fl0/graph"
import { api, type RunFlow } from "../lib/api.ts"
import { useCatalog } from "../lib/catalog.ts"
import { estimatedSize } from "../lib/layout.ts"
import { nodeAttempts, nodeSpentUsd, passAttempts, type NodeLog, type RunSummary } from "../lib/runLog.ts"
import { isLive, withRun, type RunNodeStatus } from "../lib/runOverlay.ts"
import { toFlow, type CanvasNode } from "../lib/toFlow.ts"
import { useRefitOnPanel } from "../lib/useRefitOnPanel.ts"
import { useRun } from "../lib/useRun.ts"
import { limitsVersion, useLimits } from "../lib/useLimits.ts"
import type { LimitsInForce } from "../lib/api.ts"
import { runColor } from "../lib/minimap.ts"
import { useZoomBand } from "../lib/zoom.ts"
import { BendEdge, SmoothBendableEdge } from "../edges/BendEdge.tsx"
import { LoopEdge } from "../edges/LoopEdge.tsx"
import { RunEdge } from "../edges/RunEdge.tsx"
import { NodeIcon } from "../nodes/icons.tsx"
import { NodeCard } from "../nodes/NodeCard.tsx"
import { RunMarker } from "../nodes/RunMarker.tsx"
import { NodeLimits } from "./NodeLimits.tsx"
import { NodeLogView } from "./NodeLogView.tsx"
import { RunPanel } from "./RunPanel.tsx"
import { StopRunButton } from "./StopRunButton.tsx"

// The editor's own, so a Run is drawn as its Flow is; with no EdgeEditingContext here, the edges offer no bend handles.
const nodeTypes = { step: NodeCard, run: RunMarker }
const edgeTypes = { loop: LoopEdge, bend: BendEdge, run: RunEdge, smoothstep: SmoothBendableEdge }

type Loaded = { state: "loading" } | { state: "error"; message: string } | ({ state: "flow" } & RunFlow)

// One Run on the Flow it ran on: a canvas nothing can be changed on, the Run's steps beside it, and a Node's log when one is picked.
// compact shows the canvas alone, for two side by side; viewport and onViewportChange let them pan and zoom together.
export type RunCanvasProps = {
  run: RunSummary
  compact?: boolean
  viewport?: Viewport
  onViewportChange?: (viewport: Viewport) => void
}

// A side-by-side pane is narrow, so the compact fit leaves room for every Node; xyflow reads a bare number as pixels.
export const COMPACT_FIT = { padding: "10%" } as const

export function RunCanvas(props: RunCanvasProps) {
  // Keyed, so another Run starts with nothing picked, measured or loaded.
  return <RunView key={props.run.id} {...props} />
}

function RunView({ run, compact = false, viewport, onViewportChange }: RunCanvasProps) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" })
  const [picked, setPicked] = useState<string>()
  const [measured, setMeasured] = useState<Map<string, Dimensions>>(new Map())
  const { overlay, events } = useRun(run.id)
  const { limits, refresh } = useLimits(run.id, limitsVersion(events))
  const { fitView } = useReactFlow()
  const flow = loaded.state === "flow" ? loaded.flow : undefined

  useEffect(() => {
    let live = true
    api.runFlow(run.id)
      .then((found): Loaded => ({ state: "flow", ...found }))
      .catch((err: Error): Loaded => ({ state: "error", message: err.message }))
      .then(next => live && setLoaded(next))

    return () => { live = false }
  }, [run.id])

  // A long Flow is too small to read whole, so picking a Node brings it close; closing its log shows the whole Flow again.
  const frame = (nodeId: string | undefined) => void fitView(nodeId ? { nodes: [{ id: nodeId }], duration: 300, maxZoom: 0.9 } : { duration: 300 })

  useRefitOnPanel(Boolean(picked), () => frame(picked))
  // Tells app.css how far out the canvas is zoomed, without re-rendering a Node.
  const zoom = useZoomBand()

  useEffect(() => {
    if (picked) frame(picked)
  }, [picked])

  // A shared viewport is set by the first fit, made from estimated sizes; once the Nodes are measured, fit again.
  const fitted = useRef(false)
  useEffect(() => {
    if (!compact || fitted.current || !flow || !measured.size) return
    const timer = setTimeout(() => {
      fitted.current = true
      void fitView(COMPACT_FIT)
    }, 250)

    return () => clearTimeout(timer)
  }, [compact, flow, measured])

  const view = useMemo(() => {
    if (!flow) return { nodes: [], edges: [] }
    const { nodes, edges } = toFlow(flow, undefined, n => measured.get(n.id) ?? estimatedSize(n))

    return withRun({ nodes: nodes.map((n): CanvasNode => ({ ...n, selected: n.id === picked, measured: measured.get(n.id) })), edges }, overlay)
  }, [flow, measured, picked, overlay])

  // Only sizes are kept, which the edges need to route; nothing here moves, selects or removes a Node.
  function keepSizes(changes: NodeChangeset<CanvasNode>) {
    const sized: [string, Dimensions][] = []
    for (const c of changes.toArray()) {
      if (c.type === "dimensions" && c.dimensions) sized.push([c.id, c.dimensions])
    }

    if (sized.length) setMeasured(m => new Map([...m, ...sized]))
  }

  if (loaded.state === "loading") return <div className="grid h-full min-h-0 flex-1 place-items-center"><span className="loading loading-spinner" aria-label="Loading the Run's Flow" /></div>
  if (loaded.state === "error") return <div className="grid h-full min-h-0 flex-1 place-items-center"><p role="alert" className="text-sm text-error">Could not load this Run's Flow: {loaded.message}</p></div>

  const nodeOf = (id: string) => loaded.flow.nodes.find(n => n.id === id)

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1">
      <div className="run-canvas relative min-w-0 flex-1">
        <ReactFlow
          nodes={view.nodes}
          edges={view.edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={keepSizes}
          ref={zoom.ref}
          onInit={zoom.onInit}
          onMove={zoom.onMove}
          {...(viewport && onViewportChange ? { viewport, onViewportChange } : {})}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          edgesReconnectable={false}
          // Nothing is selectable, so no edge shows as selected; a Node with a click handler still takes the click.
          elementsSelectable={false}
          deleteKeyCode={null}
          forceColorMode="dark"
          fitView
          {...(compact ? { fitViewOptions: COMPACT_FIT } : {})}
          // Lower than the editor's: the whole of a long Flow has to fit beside two side columns.
          // Half the width again in a side-by-side compare, so a long Flow can still be seen whole.
          minZoom={compact ? 0.03 : 0.1}
          onNodeClick={(_, n) => !compact && n.type === "step" && setPicked(n.id)}
          onPaneClick={() => setPicked(undefined)}
        >
          <Controls showInteractive={false} />
          {!compact && <MiniMap pannable zoomable nodeColor={runColor} nodeStrokeWidth={0} nodeBorderRadius={4} />}
        </ReactFlow>
        {!loaded.exact && (
          <span
            className="badge badge-warning badge-sm absolute left-3 top-3 z-10 gap-1"
            title="The Flow as it was for this Run was not recorded, so its Nodes and edges may not match what ran."
          >
            <TriangleAlert size={12} />v{run.flowVersion} not kept · showing the current Flow
          </span>
        )}
      </div>
      {!compact && <RunPanel
        overlay={overlay}
        labelOf={id => nodeOf(id)?.label ?? id}
        subject={run.subject}
        picked={picked}
        onPick={setPicked}
        actions={<StopRunButton run={run} flowName={loaded.flow.name || run.flowId} overlay={overlay} />}
        limits={limits}
        onLimitsChanged={refresh}
      />}
      {picked && (
        <NodeRunLog
          key={picked}
          nodeId={picked}
          node={nodeOf(picked)}
          status={overlay.nodes[picked]?.status}
          attempts={nodeAttempts(events, picked)}
          attemptsUsed={passAttempts(events, picked)}
          totalUsd={nodeSpentUsd(events, picked)}
          limits={limits?.nodes[picked] && limits}
          finished={!isLive(overlay)}
          onLimitsChanged={refresh}
          onClose={() => setPicked(undefined)}
        />
      )}
    </div>
  )
}

// Full class strings, so Tailwind sees them whole.
const BADGE: Record<RunNodeStatus["kind"], string> = {
  running: "badge badge-sm badge-neutral shrink-0",
  finished: "badge badge-sm badge-success shrink-0",
  waiting: "badge badge-sm badge-warning shrink-0",
  failed: "badge badge-sm badge-error shrink-0",
  "timed-out": "badge badge-sm badge-neutral shrink-0",
  stopped: "badge badge-sm badge-neutral shrink-0",
}

type LogProps = {
  nodeId: string
  // Missing when the Flow shown is not the version that ran and no longer has the Node.
  node?: FlowNode
  status?: RunNodeStatus
  attempts: NodeLog[]
  // Attempts of the current pass only, which is what the Node's maxAttempts caps.
  attemptsUsed: number
  // What the Node spent over every attempt, retried ones included.
  totalUsd: number
  // The Run's limits, when the Node has one of its own.
  limits?: LimitsInForce
  finished: boolean
  onLimitsChanged(): void
  onClose(): void
}

// What the picked Node did in this Run: the newest attempt unless another is picked.
function NodeRunLog({ nodeId, node, status, attempts, attemptsUsed, totalUsd, limits, finished, onLimitsChanged, onClose }: LogProps) {
  const catalog = useCatalog()
  const [pickedAttempt, setPickedAttempt] = useState<number>()
  const index = Math.min(pickedAttempt ?? attempts.length - 1, attempts.length - 1)

  return (
    <aside className="flex w-[28rem] shrink-0 flex-col border-l border-base-300 bg-base-200" aria-label="Node log">
      <div className="flex items-center gap-2 p-4 pb-2">
        {node && <NodeIcon node={node} catalog={catalog} className="shrink-0" />}
        <h2 className="min-w-0 flex-1 truncate font-bold">{node?.label || nodeId}</h2>
        {status && <span className={BADGE[status.kind]}>{status.kind === "timed-out" ? "timed out" : status.kind}</span>}
        <button type="button" className="btn btn-ghost btn-sm btn-square" onClick={onClose} aria-label="Close"><X size={16} /></button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 pt-2">
        {limits?.nodes[nodeId] && (
          <NodeLimits key={`${limits.runId}:${nodeId}`} runId={limits.runId} nodeId={nodeId} limits={limits.nodes[nodeId]} spentUsd={attempts.at(-1)?.costUsd ?? 0} totalUsd={totalUsd} attemptsUsed={attemptsUsed} finished={finished} onChanged={onLimitsChanged} />
        )}
        {attempts.length > 1 && (
          <div role="group" aria-label="Attempt" className="join">
            {attempts.map((attempt, i) => (
              <button
                key={i}
                type="button"
                className={i === index ? "join-item btn btn-xs btn-primary" : "join-item btn btn-xs btn-ghost"}
                title={attempt.status.kind}
                aria-pressed={i === index}
                onClick={() => setPickedAttempt(i)}
              >
                {i + 1}
              </button>
            ))}
          </div>
        )}
        {attempts.length
          ? <NodeLogView log={attempts[index]!} />
          : <p className="text-sm opacity-50">Not reached in this Run.</p>}
      </div>
    </aside>
  )
}
