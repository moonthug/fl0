import { X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { api, type RunFlow } from "../lib/api.ts"
import type { LogsFilter, RunTab } from "../lib/route.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { overlayAfterRetries } from "../lib/runOverlay.ts"
import { limitsVersion, useLimits } from "../lib/useLimits.ts"
import { useRun } from "../lib/useRun.ts"
import { RunCanvas } from "./RunCanvas.tsx"
import { RunHeader } from "./RunHeader.tsx"
import { RunLogsTab, type RunLogsFilter } from "./RunLogsTab.tsx"
import { RunTabs } from "./RunTabs.tsx"

type Props = {
  run: RunSummary
  // Logs when left out.
  tab?: RunTab
  onTab(tab: RunTab | undefined): void
  flowName?: string
  // What the Logs tab starts on, from the URL: a level, a search, a Node type and a Node to open.
  logs?: Pick<LogsFilter, "level" | "q" | "nodeType" | "node">
  // The Logs tab's filters changed, for the URL to keep.
  onLogs?(logs: RunLogsFilter): void
  // Back to every Run's Logs, when there is a page of them to go back to.
  onClose?(): void
}

// The picked Run: its header line, then its Logs or its Flow; the Run is read once here for both.
export function RunDetail({ run, tab, onTab, flowName, logs, onLogs, onClose }: Props) {
  const { overlay: streamed, events } = useRun(run.id)
  const { limits, refresh } = useLimits(run.id, limitsVersion(events))
  const [loaded, setLoaded] = useState<RunFlow | { error: string }>()
  // A Node picked on the canvas, counted so picking the same one again opens its row again.
  const [pick, setPick] = useState<{ id: string; n: number } | undefined>(() => logs?.node ? { id: logs.node, n: 0 } : undefined)
  // Another link to this Run may name another Node to open.
  const [linkedNode, setLinkedNode] = useState(logs?.node)
  if (linkedNode !== logs?.node) {
    setLinkedNode(logs?.node)
    if (logs?.node) setPick(p => ({ id: logs.node!, n: (p?.n ?? 0) + 1 }))
  }

  useEffect(() => {
    let live = true
    api.runFlow(run.id).then(found => live && setLoaded(found), (err: Error) => live && setLoaded({ error: err.message }))

    return () => { live = false }
  }, [run.id])

  const flow = loaded && "flow" in loaded ? loaded : undefined
  // A retry's cut needs the Flow and the whole log, so only a retried Run is folded again.
  const retried = events.some(e => e.kind === "run.retried")
  const folded = useMemo(() => (flow && retried ? overlayAfterRetries(streamed, events, flow.flow) : streamed), [flow, retried, events, streamed])
  // Until the stream replays, the list's status is the one to show.
  const overlay = events.length ? folded : { ...folded, status: run.status }
  const states = Object.values(overlay.nodes).map(n => n.status.kind)
  const failed = states.filter(kind => kind === "failed").length
  const asks = states.includes("waiting")

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <RunHeader run={run} flowName={flowName || flow?.flow.name || run.flowId} overlay={overlay} limits={limits} onLimitsChanged={refresh} />
      <RunTabs tab={tab} onTab={onTab} logsBadges={<>
        {failed > 0 && <span className="badge badge-xs badge-error">{failed} failed</span>}
        {asks && <span className="badge badge-xs badge-warning">asks</span>}
      </>} end={onClose && (
        <button type="button" className="btn btn-sm gap-1" aria-label="Back to every Run's Logs" onClick={onClose}><X size={14} aria-hidden />All Logs</button>
      )} />
      {tab !== "flow"
        ? <RunLogsTab run={run} overlay={overlay} events={events} limits={limits} onLimitsChanged={refresh} focus={pick} flowNodes={flow?.flow.nodes} level={logs?.level} q={logs?.q} nodeType={logs?.nodeType} onFilter={onLogs} />
        : flow
          ? <RunCanvas run={run} overlay={overlay} loaded={flow} onPickNode={id => { setPick(p => ({ id, n: (p?.n ?? 0) + 1 })); onTab(undefined) }} />
          : loaded
            ? <div className="grid min-h-0 flex-1 place-items-center"><p role="alert" className="text-sm text-error">Could not load this Run's Flow: {"error" in loaded && loaded.error}</p></div>
            : <div className="grid min-h-0 flex-1 place-items-center"><span className="loading loading-spinner" aria-label="Loading the Run's Flow" /></div>}
    </div>
  )
}
