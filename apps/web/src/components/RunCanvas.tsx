import type { Viewport } from "@xyflow/react"
import { TriangleAlert } from "lucide-react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { api, type RunFlow } from "../lib/api.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { overlayAfterRetries, withRun, type RunOverlay } from "../lib/runOverlay.ts"
import { useRun } from "../lib/useRun.ts"
import { runColor } from "../lib/minimap.ts"
import { ReadOnlyCanvas, type CanvasView } from "./ReadOnlyCanvas.tsx"

type Loaded = { state: "loading" } | { state: "error"; message: string } | ({ state: "flow" } & RunFlow)

// One Run on the Flow it ran on: a canvas nothing can be changed on, each Node marked with how it went.
// compact shows the canvas alone, for two side by side; viewport and onViewportChange let them pan and zoom together.
// onPickNode hears a clicked Node, so the Run's page can open its row on the Logs tab.
// overlay and loaded are the Run and its Flow where the caller already reads them; without them the canvas reads its own.
export type RunCanvasProps = {
  overlay?: RunOverlay
  loaded?: RunFlow
  run: RunSummary
  compact?: boolean
  viewport?: Viewport
  onViewportChange?: (viewport: Viewport) => void
  onPickNode?: (nodeId: string) => void
}

export { COMPACT_FIT } from "./ReadOnlyCanvas.tsx"

export function RunCanvas(props: RunCanvasProps) {
  // Keyed, so another Run starts with nothing measured or loaded.
  return props.overlay && props.loaded
    ? <RunDrawn key={props.run.id} {...props} overlay={props.overlay} loaded={props.loaded} />
    : <RunView key={props.run.id} {...props} />
}

function RunView(props: RunCanvasProps) {
  const { run } = props
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" })
  const { overlay: streamed, events } = useRun(run.id)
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

  if (loaded.state === "loading") return <div className="grid h-full min-h-0 flex-1 place-items-center"><span className="loading loading-spinner" aria-label="Loading the Run's Flow" /></div>
  if (loaded.state === "error") return <div className="grid h-full min-h-0 flex-1 place-items-center"><p role="alert" className="text-sm text-error">Could not load this Run's Flow: {loaded.message}</p></div>

  return <RunDrawn {...props} overlay={overlay} loaded={loaded} />
}

function RunDrawn({ run, overlay, loaded, compact = false, viewport, onViewportChange, onPickNode }: RunCanvasProps & { overlay: RunOverlay; loaded: RunFlow }) {
  const decorate = useCallback((view: CanvasView) => withRun(view, overlay), [overlay])

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1">
      <div className="run-canvas relative min-w-0 flex-1">
        <ReadOnlyCanvas
          flow={loaded.flow}
          decorate={decorate}
          onPick={compact || !onPickNode ? undefined : id => id && onPickNode(id)}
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
    </div>
  )
}
