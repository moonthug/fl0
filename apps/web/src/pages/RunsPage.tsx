import { useNeedsYou } from "../lib/needsYou.ts"
import { GitCompareArrows, SearchX, TriangleAlert } from "lucide-react"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { AllLogs } from "../components/AllLogs.tsx"
import { RunDetail } from "../components/RunDetail.tsx"
import { RunCompare } from "../components/RunCompare.tsx"
import { PageHeader } from "../components/PageHeader.tsx"
import { RunList, SIDE_BADGE } from "../components/RunList.tsx"
import { ResumingProvider } from "../lib/resuming.tsx"
import { api, type FlowSummary } from "../lib/api.ts"
import type { Part } from "../lib/attempts.ts"
import type { LogsFilter, RunsFilter, RunTab } from "../lib/route.ts"
import { flowRunsKey, useRuns } from "../lib/useRuns.ts"

// The Runs page: the list of Runs on the left, the picked Run's Logs or Flow on the right, or every Run's Logs when none is picked.
// nav is the header's folder badge and its tabs, which the app shell owns.
// compare is two Runs in the URL to show beside the list instead of one Run; filter is what the list narrows to, from the URL too.
type Props = {
  runId?: string
  compare?: [string, string]
  filter?: RunsFilter
  // The picked Run's tab, Logs when left out.
  tab?: RunTab
  onTab?(tab: RunTab | undefined): void
  // A row opened or closed on the picked Run's Logs, for the URL's node to follow, with the attempt and part shown in it.
  onNode?(node: string | undefined, at?: { attempt?: number; part?: Part }): void
  onSelect(runId: string | undefined): void
  onFilter?(filter: RunsFilter | undefined): void
  onCompare(ids: [string, string] | undefined): void
  nav: ReactNode
}

const ENDED_BADLY = ["failed", "stuck", "stopped"]

export function RunsPage({ runId, compare, filter, tab, onTab = () => {}, onNode, onSelect, onFilter = () => {}, onCompare, nav }: Props) {
  const { runs, loading, error, refresh, more, loadingMore, loadMore, loadFlow, flowPages, include } = useRuns()
  const needsYou = useNeedsYou()
  const [flows, setFlows] = useState<FlowSummary[]>([])
  // A compare's two Runs are its ticks, A and B, even when it came straight from a link.
  const [ticked, setTicked] = useState<string[]>(compare ?? [])
  const [picking, setPicking] = useState(Boolean(compare))
  useEffect(() => {
    if (!compare) return
    setTicked(compare)
    setPicking(true)
  }, [compare?.[0], compare?.[1]])
  // Two at most: a third tick lets go of the oldest.
  const tick = (id: string) => setTicked(t => (t.includes(id) ? t.filter(x => x !== id) : [...t, id].slice(-2)))

  useEffect(() => {
    // Without the names a Run's line shows its Flow's id, and the Runs error already says the server is away.
    api.flows().then(setFlows).catch(() => {})
  }, [])

  const flowNames = useMemo(() => Object.fromEntries(flows.map(f => [f.id, f.name])), [flows])
  // The Run in the URL, by its id or, as old Logs links had, the start of it when that starts one Run only.
  // The start is taken only once the server has been asked, as Runs past the pages read may start with it too.
  const exact = runs.find(r => r.id === runId)
  const failing = Boolean(error)
  const [readFor, setReadFor] = useState<string>()
  const starting = runId && !exact ? runs.filter(r => r.id.startsWith(runId)) : []
  const run = exact ?? (readFor === runId && starting.length === 1 ? starting[0] : undefined)
  const parentRun = run?.parent && runs.find(r => r.id === run.parent!.runId)

  // A Run linked to from before the pages read reach it is read on its own; until then the page waits rather than say it's missing.
  useEffect(() => {
    // A read that failed leaves the page waiting, and is tried again once the Runs can be read.
    if (!runId || exact || loading || failing) return
    let live = true
    void include(runId).then(read => live && read && setReadFor(runId))

    return () => { live = false }
  }, [runId, exact, loading, failing, include])

  // The Runs narrowed to may lie past the pages read, so their own newest are read too; an ending is only ever that of a Run that didn't succeed.
  const { flow, ending, find, status, days, ...logsOwn } = filter ?? {}
  const statuses = status?.flatMap(s => (s === "running" ? ["running", "waiting"] : [s])).join()
  const narrowed = useMemo(() => {
    const only = statuses?.split(",") ?? (ending ? ENDED_BADLY : undefined)
    const query = { ...(flow && { flow }), ...(only && { status: only }), ...(find && { q: find }), ...(days && days !== "all" && { days }) }

    return Object.keys(query).length ? query : undefined
  }, [flow, ending, statuses, find, days])
  const moreNarrowed = narrowed && flowPages[flowRunsKey(narrowed)]
  useEffect(() => {
    if (narrowed && moreNarrowed === undefined && !loading) loadFlow(narrowed)
  }, [narrowed, moreNarrowed, loading, failing, loadFlow])

  // The Logs share the list's Flow; a Run picked from them is picked on the page, so none is kept here.
  const logsFilter: LogsFilter = { ...(flow && { flow }), ...logsOwn }
  const listOwn = { ...(find && { find }), ...(status && { status }), ...(days && { days }) }
  const onLogsFilter = ({ run: _run, ...logs }: LogsFilter) => {
    const next: RunsFilter = { ...logs, ...listOwn, ...(ending && logs.flow === flow && { ending }) }
    onFilter(Object.keys(next).length ? next : undefined)
  }
  // The Logs' filters, for the picked Run's Logs tab to start on; they stay in the URL, so a reload or a shared link shows the same.
  const { level, q, node, nodeType, attempt, part } = logsFilter
  const runLogs = useMemo(
    () => (level || q || node || nodeType ? { ...(level && { level }), ...(q && { q }), ...(nodeType && { nodeType }), ...(node && { node, ...(attempt && { attempt }), ...(part && { part }) }) } : undefined),
    [level, q, nodeType, node, attempt, part],
  )
  // The Run's Logs tab changes Level, search and Node type in place, and the URL follows.
  const onRunLogs = (logs: Pick<LogsFilter, "level" | "q" | "nodeType">) => {
    const { level: _l, q: _q, nodeType: _t, ...rest } = filter ?? {}
    const next: RunsFilter = { ...rest, ...(logs.level && { level: logs.level }), ...(logs.q && { q: logs.q }), ...(logs.nodeType && { nodeType: logs.nodeType }) }
    onFilter(Object.keys(next).length ? next : undefined)
  }

  // The list sets only its own filters, so the Logs' own are kept across it.
  const onListFilter = (list: RunsFilter | undefined) => {
    const next: RunsFilter = { ...list, ...logsOwn }
    onFilter(Object.keys(next).length ? next : undefined)
  }

  // Only two Runs of one Flow, maybe on two versions of it, share the Nodes a compare lines up.
  const flowsTicked = new Set(ticked.map(id => runs.find(r => r.id === id)?.flowId))
  const differentFlows = ticked.length === 2 && flowsTicked.size > 1

  const stopPicking = () => { setPicking(false); setTicked([]) }

  const header = picking && (
    <div className="flex min-h-12 items-center gap-2 border-b border-base-300 bg-base-300/40 px-3 py-2 text-sm" data-compare-bar>
      {ticked.length === 0
        ? <span className="text-xs text-base-content/60">Tick two Runs of one Flow</span>
        : (
          <>
            <span className="font-semibold">{ticked.length} ticked</span>
            {ticked.map((id, i) => <span key={id} className={SIDE_BADGE[i]}>{i ? "B" : "A"}</span>)}
            <span className="flex-1" />
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setTicked([])}>Clear</button>
            {differentFlows && (
              <span className="text-warning" data-different-flows title="Compare two Runs of the same Flow">
                <TriangleAlert size={14} aria-label="Runs of different Flows" />
              </span>
            )}
            <button
              type="button"
              className="btn btn-primary btn-xs gap-1"
              disabled={ticked.length !== 2 || differentFlows}
              onClick={() => onCompare([ticked[0]!, ticked[1]!])}
            >
              <GitCompareArrows size={14} aria-hidden />Compare
            </button>
          </>
        )}
    </div>
  )

  return (
    <ResumingProvider flows={flows}>
    <div className="flex h-screen flex-col">
      <PageHeader nav={nav} />

      {error && <div role="alert" className="alert alert-error alert-soft mx-4 mt-2 py-2 text-sm">{error}. Is the server running?</div>}

      <main className="flex min-h-0 flex-1">
        {loading
          ? <aside className="grid w-110 max-w-[40vw] shrink-0 place-items-center border-r border-base-300 bg-base-200" aria-label="Runs"><span className="loading loading-spinner" /></aside>
          : <RunList runs={runs} flowNames={flowNames} selected={run?.id} onSelect={onSelect} onStopped={refresh} ticked={ticked} onTick={picking ? tick : undefined} comparing={picking} onCompare={() => (picking ? stopPicking() : setPicking(true))} header={header} filter={filter} onFilter={onListFilter} more={narrowed ? moreNarrowed : more} loadingMore={loadingMore} onMore={narrowed ? () => loadFlow(narrowed) : loadMore} needsYou={needsYou.items} onDismiss={needsYou.dismiss} />}
        <section className="flex min-w-0 flex-1">
          {compare && <RunCompare key={compare.join("/")} ids={compare} tab={tab} onTab={onTab} onClose={() => onCompare(undefined)} />}
          {!compare && run && <RunDetail key={run.id} run={run} tab={tab} onTab={onTab} flowName={flowNames[run.flowId]} logs={runLogs} onLogs={onRunLogs} onNode={onNode} onClose={() => onSelect(undefined)}
            parentRun={parentRun} parentFlowName={parentRun && flowNames[parentRun.flowId]} onParent={onSelect} />}
          {!compare && !runId && !loading && <AllLogs filter={logsFilter} onFilter={onLogsFilter} onPickRun={onSelect} />}
          {!compare && runId && !run && !loading && (readFor === runId
            ? <p className="m-auto flex flex-col items-center gap-2 text-base-content/50" role="status">
                <SearchX className="size-6" aria-hidden />
                {starting.length > 1 ? `${runId} matches more than one Run` : `Run ${runId} not found`}
              </p>
            : <span className="loading loading-spinner m-auto" />)}
        </section>
      </main>
    </div>
    </ResumingProvider>
  )
}
