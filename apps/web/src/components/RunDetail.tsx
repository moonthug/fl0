import { useEffect, useMemo, useState } from "react"
import { api, type RunFlow } from "../lib/api.ts"
import type { RunTab } from "../lib/route.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { overlayAfterRetries } from "../lib/runOverlay.ts"
import { limitsVersion, useLimits } from "../lib/useLimits.ts"
import { useRun } from "../lib/useRun.ts"
import { RunCanvas } from "./RunCanvas.tsx"
import { RunHeader } from "./RunHeader.tsx"
import { RunLogsTab } from "./RunLogsTab.tsx"

type Props = {
  run: RunSummary
  // Logs when left out.
  tab?: RunTab
  onTab(tab: RunTab | undefined): void
  // The Node whose row is open on Logs, kept in the URL; onNode opens one on the Logs tab, or closes it.
  node?: string
  onNode?(id: string | undefined): void
  flowName?: string
}

const TAB = "tab gap-2"
const TAB_ON = "tab tab-active gap-2"

// The picked Run: its header line, then its Logs or its Flow; the Run is read once here for both.
export function RunDetail({ run, tab, onTab, node, onNode = () => onTab(undefined), flowName }: Props) {
  const { overlay: streamed, events } = useRun(run.id)
  const { limits, refresh } = useLimits(run.id, limitsVersion(events))
  const [loaded, setLoaded] = useState<RunFlow | { error: string }>()
  // A Node picked on the canvas or named in the URL, counted so picking the same one again opens its row again.
  const [pick, setPick] = useState<{ id: string; n: number } | undefined>(() => (node ? { id: node, n: 0 } : undefined))

  // Back on Logs from Flow, the Node in the URL opens again.
  const [shownTab, setShownTab] = useState(tab)
  if (shownTab !== tab) {
    setShownTab(tab)
    if (tab !== "flow" && node) setPick(p => ({ id: node, n: (p?.n ?? 0) + 1 }))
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

  // L and F switch tabs, except while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || el?.closest?.("input, textarea, select, [contenteditable=true]")) return
      if (e.key === "l" || e.key === "L") onTab(undefined)
      if (e.key === "f" || e.key === "F") onTab("flow")
    }
    window.addEventListener("keydown", onKey)

    return () => window.removeEventListener("keydown", onKey)
  }, [onTab])

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <RunHeader run={run} flowName={flowName || flow?.flow.name || run.flowId} overlay={overlay} limits={limits} onLimitsChanged={refresh} />
      <div role="tablist" className="tabs tabs-border border-b border-base-300 px-2 text-sm">
        <button type="button" role="tab" aria-selected={tab !== "flow"} className={tab !== "flow" ? TAB_ON : TAB} onClick={() => onTab(undefined)}>
          Logs<kbd className="kbd kbd-xs">L</kbd>
          {failed > 0 && <span className="badge badge-xs badge-error">{failed} failed</span>}
          {asks && <span className="badge badge-xs badge-warning">asks</span>}
        </button>
        <button type="button" role="tab" aria-selected={tab === "flow"} className={tab === "flow" ? TAB_ON : TAB} onClick={() => onTab("flow")}>
          Flow<kbd className="kbd kbd-xs">F</kbd>
        </button>
      </div>
      {tab !== "flow"
        ? <RunLogsTab run={run} overlay={overlay} events={events} limits={limits} onLimitsChanged={refresh} focus={pick} flowNodes={flow?.flow.nodes} onOpen={onNode} />
        : flow
          ? <RunCanvas run={run} overlay={overlay} loaded={flow} onPickNode={id => { setPick(p => ({ id, n: (p?.n ?? 0) + 1 })); onNode(id) }} />
          : loaded
            ? <div className="grid min-h-0 flex-1 place-items-center"><p role="alert" className="text-sm text-error">Could not load this Run's Flow: {"error" in loaded && loaded.error}</p></div>
            : <div className="grid min-h-0 flex-1 place-items-center"><span className="loading loading-spinner" aria-label="Loading the Run's Flow" /></div>}
    </div>
  )
}
