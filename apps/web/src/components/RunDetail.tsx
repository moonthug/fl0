import { X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { api, type RunFlow } from "../lib/api.ts"
import type { Part } from "../lib/attempts.ts"
import type { LogsFilter, RunTab } from "../lib/route.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { overlayAfterRetries } from "../lib/runOverlay.ts"
import { limitsVersion, useLimits } from "../lib/useLimits.ts"
import { useRun } from "../lib/useRun.ts"
import { RunCanvas } from "./RunCanvas.tsx"
import { RunHeader } from "./RunHeader.tsx"
import { RunLogsTab, type RunLogsFilter } from "./RunLogsTab.tsx"
import { RunTabs } from "./RunTabs.tsx"
import { RunTimelineTab } from "./RunTimelineTab.tsx"
import { WhatWentWrong } from "./WhatWentWrong.tsx"

type Props = {
  run: RunSummary
  // Logs when left out.
  tab?: RunTab
  onTab(tab: RunTab | undefined): void
  // Opens a Node's row on the Logs tab, or closes it, for the URL's node to follow; at is the attempt and part shown in it.
  onNode?(id: string | undefined, at?: { attempt?: number; part?: Part }): void
  flowName?: string
  // What the Logs tab starts on, from the URL: a level, a search, a Node type and a Node to open, at an attempt and part.
  logs?: Pick<LogsFilter, "level" | "q" | "nodeType" | "node" | "attempt" | "part">
  // The Logs tab's filters changed, for the URL to keep.
  onLogs?(logs: RunLogsFilter): void
  // Back to every Run's Logs, when there is a page of them to go back to.
  onClose?(): void
  // A child Run's parent, when loaded, its Flow's name, and how to open it, for the header's breadcrumb.
  parentRun?: RunSummary
  parentFlowName?: string
  onParent?(runId: string): void
}

// The picked Run: its header line, then its Logs or its Flow; the Run is read once here for both.
export function RunDetail({ run, tab, onTab, onNode: toUrl, flowName, logs, onLogs, onClose, parentRun, parentFlowName, onParent }: Props) {
  const node = logs?.node
  // Without a URL to hold the open Node, opening one is only a switch to Logs.
  const onNode = toUrl ?? (() => onTab(undefined))
  const { overlay: streamed, events, replayed } = useRun(run.id)
  const { limits, refresh } = useLimits(run.id, limitsVersion(events))
  const [loaded, setLoaded] = useState<RunFlow | { error: string }>()
  // A Node picked on the canvas or named in the URL, counted so picking the same one again opens its row again.
  const [pick, setPick] = useState<{ id: string; n: number } | undefined>(() => (node ? { id: node, n: 0 } : undefined))

  // The Node this tab last put in the URL, so only a Node from elsewhere (a link, back) opens again.
  const [reported, setReported] = useState<{ id?: string }>()
  const report = (id: string | undefined, at?: { attempt?: number; part?: Part }) => { setReported({ id }); onNode(id, at) }

  // Back on Logs from Flow, or sent to another Node, the URL's Node is the one open.
  const [shown, setShown] = useState({ tab, node })
  if (shown.tab !== tab || shown.node !== node) {
    // Back on Logs from another tab.
    const back = shown.tab !== undefined && tab === undefined
    const moved = shown.node !== node && !(reported && reported.id === node)
    setShown({ tab, node })
    if (reported) setReported(undefined)
    if (tab === undefined && (moved || (toUrl && back))) setPick(p => (node ? { id: node, n: (p?.n ?? 0) + 1 } : undefined))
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
  const overlay = events.length ? folded : { ...folded, status: run.status, pausedUntil: run.pausedUntil }
  const states = Object.values(overlay.nodes).map(n => n.status.kind)
  const failed = states.filter(kind => kind === "failed").length
  const asks = states.includes("waiting")

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <RunHeader run={run} flowName={flowName || flow?.flow.name || run.flowId} overlay={overlay} limits={limits} onLimitsChanged={refresh} parentRun={parentRun} parentFlowName={parentFlowName} onParent={onParent} />
      <RunTabs tab={tab} onTab={onTab} timeline logsBadges={<>
        {failed > 0 && <span className="badge badge-xs badge-error">{failed} failed</span>}
        {asks && <span className="badge badge-xs badge-warning">asks</span>}
      </>} end={onClose && (
        <button type="button" className="btn btn-sm gap-1" aria-label="Back to every Run's Logs" onClick={onClose}><X size={14} aria-hidden />All Logs</button>
      )} />
      {tab === undefined && (overlay.status === "failed" || overlay.status === "stopped") && flow && <WhatWentWrong run={{ ...run, status: overlay.status }} events={events} flow={flow.flow} />}
      {tab === "timeline"
        ? <RunTimelineTab run={run} events={events} flowNodes={flow?.flow.nodes} onOpen={(id, attempt) => { setPick(p => ({ id, n: (p?.n ?? 0) + 1 })); report(id, { attempt }) }} />
        : tab !== "flow"
        ? <RunLogsTab run={run} overlay={overlay} events={events} limits={limits} onLimitsChanged={refresh} focus={pick} flowNodes={flow?.flow.nodes} flow={flow?.flow} level={logs?.level} q={logs?.q} nodeType={logs?.nodeType} onFilter={onLogs} onOpen={(id, attempt) => report(id, attempt === undefined ? undefined : { attempt })} replayed={replayed} linked={logs} onShown={(id, attempt, part) => report(id, { ...(attempt && { attempt }), part })} />
        : flow
          ? <RunCanvas run={run} overlay={overlay} loaded={flow} onPickNode={id => { setPick(p => ({ id, n: (p?.n ?? 0) + 1 })); report(id) }} />
          : loaded
            ? <div className="grid min-h-0 flex-1 place-items-center"><p role="alert" className="text-sm text-error">Could not load this Run's Flow: {"error" in loaded && loaded.error}</p></div>
            : <div className="grid min-h-0 flex-1 place-items-center"><span className="loading loading-spinner" aria-label="Loading the Run's Flow" /></div>}
    </div>
  )
}
