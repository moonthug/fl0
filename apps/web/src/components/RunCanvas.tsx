import { useReactFlow, type Viewport } from "@xyflow/react"
import { ScrollText, TriangleAlert, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useState } from "react"
import type { Flow, FlowNode } from "@fl0/graph"
import { api, type RunFlow } from "../lib/api.ts"
import { useCatalog } from "../lib/catalog.ts"
import { logsHref } from "../lib/route.ts"
import { nodeAttempts, nodeSpentUsd, passAttempts, type NodeLog, type RunSummary } from "../lib/runLog.ts"
import { isLive, overlayAfterRetries, withRun, type RunNodeStatus } from "../lib/runOverlay.ts"
import { useRefitOnPanel } from "../lib/useRefitOnPanel.ts"
import { useRun } from "../lib/useRun.ts"
import { limitsVersion, useLimits } from "../lib/useLimits.ts"
import type { LimitsInForce } from "../lib/api.ts"
import { runColor } from "../lib/minimap.ts"
import { NodeIcon } from "../nodes/icons.tsx"
import { NodeLimits } from "./NodeLimits.tsx"
import { NodeLogView } from "./NodeLogView.tsx"
import { ReadOnlyCanvas, type CanvasView } from "./ReadOnlyCanvas.tsx"
import { RunPanel } from "./RunPanel.tsx"
import { RetryButton } from "./RetryButton.tsx"
import { StopRunButton } from "./StopRunButton.tsx"

type Loaded = { state: "loading" } | { state: "error"; message: string } | ({ state: "flow" } & RunFlow)

// One Run on the Flow it ran on: a canvas nothing can be changed on, the Run's steps beside it, and a Node's log when one is picked.
// compact shows the canvas alone, for two side by side; viewport and onViewportChange let them pan and zoom together.
export type RunCanvasProps = {
  run: RunSummary
  compact?: boolean
  viewport?: Viewport
  onViewportChange?: (viewport: Viewport) => void
}

export { COMPACT_FIT } from "./ReadOnlyCanvas.tsx"

export function RunCanvas(props: RunCanvasProps) {
  // Keyed, so another Run starts with nothing picked, measured or loaded.
  return <RunView key={props.run.id} {...props} />
}

function RunView({ run, compact = false, viewport, onViewportChange }: RunCanvasProps) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" })
  const [picked, setPicked] = useState<string>()
  const { overlay: streamed, events } = useRun(run.id)
  const { limits, refresh } = useLimits(run.id, limitsVersion(events))
  const { fitView } = useReactFlow()
  const flow = loaded.state === "flow" ? loaded.flow : undefined
  // A retry's cut needs the Flow and the whole log, so only a retried Run is folded again; others keep the streamed overlay.
  const retried = events.some(e => e.kind === "run.retried")
  const overlay = useMemo(() => (flow && retried ? overlayAfterRetries(streamed, events, flow) : streamed), [flow, retried, events, streamed])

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

  useEffect(() => {
    if (picked) frame(picked)
  }, [picked])

  const decorate = useCallback((view: CanvasView) => withRun(view, overlay), [overlay])

  if (loaded.state === "loading") return <div className="grid h-full min-h-0 flex-1 place-items-center"><span className="loading loading-spinner" aria-label="Loading the Run's Flow" /></div>
  if (loaded.state === "error") return <div className="grid h-full min-h-0 flex-1 place-items-center"><p role="alert" className="text-sm text-error">Could not load this Run's Flow: {loaded.message}</p></div>

  const nodeOf = (id: string) => loaded.flow.nodes.find(n => n.id === id)

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1">
      <div className="run-canvas relative min-w-0 flex-1">
        <ReadOnlyCanvas
          flow={loaded.flow}
          decorate={decorate}
          picked={picked}
          onPick={compact ? undefined : setPicked}
          nodeColor={compact ? undefined : runColor}
          compact={compact}
          {...(viewport && onViewportChange ? { viewport, onViewport: onViewportChange } : {})}
        />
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
        actions={(
          <>
            {/* The whole Run; a failed Node links to its own line from its log. */}
            <a className="btn btn-ghost btn-xs" aria-label="Logs" href={logsHref({ run: run.id })}>
              <ScrollText className="size-3.5" aria-hidden />Logs
            </a>
            <StopRunButton run={run} flowName={loaded.flow.name || run.flowId} overlay={overlay} />
            {!isLive(overlay) && <RetryButton run={{ ...run, status: overlay.status }} variant="panel" />}
          </>
        )}
        limits={limits}
        onLimitsChanged={refresh}
      />}
      {picked && (
        <NodeRunLog
          key={picked}
          runId={run.id}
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
  runId: string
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
function NodeRunLog({ runId, nodeId, node, status, attempts, attemptsUsed, totalUsd, limits, finished, onLimitsChanged, onClose }: LogProps) {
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
        {status?.kind === "failed" && (
          <div className="flex items-center gap-2">
            <a className="btn btn-outline btn-xs" aria-label="Open in Logs" href={logsHref({ run: runId, node: nodeId })}>
              <ScrollText className="size-3.5" aria-hidden />Open in Logs
            </a>
            <span className="text-xs opacity-60">this Node's line, filtered to this Run</span>
          </div>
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
