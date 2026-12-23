import { GitCompareArrows, MousePointerClick, TriangleAlert } from "lucide-react"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { RunDetail } from "../components/RunDetail.tsx"
import { RunCompare } from "../components/RunCompare.tsx"
import { RunList, SIDE_BADGE } from "../components/RunList.tsx"
import { api, type FlowSummary } from "../lib/api.ts"
import type { RunsFilter, RunTab } from "../lib/route.ts"
import { flowRunsKey, useRuns } from "../lib/useRuns.ts"

// The Runs page: the list of Runs on the left, the picked Run's Logs or Flow on the right.
// nav is the header's folder badge and its tabs, which the app shell owns.
// compare is two Runs in the URL to show beside the list instead of one Run; filter is what the list narrows to, from the URL too.
type Props = {
  runId?: string
  compare?: [string, string]
  filter?: RunsFilter
  // The picked Run's tab, Logs when left out.
  tab?: RunTab
  onTab?(tab: RunTab | undefined): void
  // The Node whose row is open on the Logs tab, from the URL.
  node?: string
  onNode?(node: string | undefined): void
  onSelect(runId: string | undefined): void
  onFilter?(filter: RunsFilter | undefined): void
  onCompare(ids: [string, string] | undefined): void
  nav: ReactNode
}

const ENDED_BADLY = ["failed", "stuck", "stopped"]

export function RunsPage({ runId, compare, filter, tab, onTab = () => {}, node, onNode, onSelect, onFilter = () => {}, onCompare, nav }: Props) {
  const { runs, loading, error, refresh, more, loadingMore, loadMore, loadFlow, flowPages, include } = useRuns()
  const [flows, setFlows] = useState<FlowSummary[]>([])
  // A compare's two Runs are its ticks, A and B, even when it came straight from a link.
  const [ticked, setTicked] = useState<string[]>(compare ?? [])
  useEffect(() => {
    if (compare) setTicked(compare)
  }, [compare?.[0], compare?.[1]])
  // Two at most: a third tick lets go of the oldest.
  const tick = (id: string) => setTicked(t => (t.includes(id) ? t.filter(x => x !== id) : [...t, id].slice(-2)))

  useEffect(() => {
    // Without the names a Run's line shows its Flow's id, and the Runs error already says the server is away.
    api.flows().then(setFlows).catch(() => {})
  }, [])

  const flowNames = useMemo(() => Object.fromEntries(flows.map(f => [f.id, f.name])), [flows])
  const run = runs.find(r => r.id === runId)

  // A Run linked to from before the pages read reach it is read on its own.
  useEffect(() => {
    if (runId && !run && !loading) include(runId)
  }, [runId, run, loading, include])

  // One Flow's Runs may lie past the pages read, so its own newest are read too; an ending is only ever that of a Run that didn't succeed.
  const { flow, ending } = filter ?? {}
  const narrowed = useMemo(() => (flow ? { flow, ...(ending && { status: ENDED_BADLY }) } : undefined), [flow, ending])
  const moreNarrowed = narrowed && flowPages[flowRunsKey(narrowed)]
  const failing = Boolean(error)
  useEffect(() => {
    if (narrowed && moreNarrowed === undefined && !loading) loadFlow(narrowed)
  }, [narrowed, moreNarrowed, loading, failing, loadFlow])

  // Only two Runs of one Flow, maybe on two versions of it, share the Nodes a compare lines up.
  const flowsTicked = new Set(ticked.map(id => runs.find(r => r.id === id)?.flowId))
  const differentFlows = ticked.length === 2 && flowsTicked.size > 1

  const header = (
    <div className="flex min-h-12 items-center gap-2 border-b border-base-300 bg-base-300/40 px-3 py-2 text-sm">
      {ticked.length === 0
        ? <span className="text-xs text-base-content/50">Tick two Runs to compare</span>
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
    <div className="flex h-screen flex-col">
      <header className="navbar gap-3 border-b border-base-300 bg-base-200 px-4">
        <span className="text-xl font-extrabold tracking-tight">fl0</span>
        {nav}
      </header>

      {error && <div role="alert" className="alert alert-error alert-soft mx-4 mt-2 py-2 text-sm">{error}. Is the server running?</div>}

      <main className="flex min-h-0 flex-1">
        {loading
          ? <aside className="grid w-80 shrink-0 place-items-center border-r border-base-300 bg-base-200" aria-label="Runs"><span className="loading loading-spinner" /></aside>
          : <RunList runs={runs} flowNames={flowNames} selected={run?.id} onSelect={onSelect} onStopped={refresh} ticked={ticked} onTick={tick} header={header} filter={filter} onFilter={onFilter} more={narrowed ? moreNarrowed : more} loadingMore={loadingMore} onMore={narrowed ? () => loadFlow(narrowed) : loadMore} />}
        <section className="flex min-w-0 flex-1">
          {compare && <RunCompare key={compare.join("/")} ids={compare} tab={tab} onTab={onTab} onClose={() => onCompare(undefined)} />}
          {!compare && run && <RunDetail key={run.id} run={run} tab={tab} onTab={onTab} node={node} onNode={onNode} flowName={flowNames[run.flowId]} />}
          {!compare && !run && !loading && (
            <p className="m-auto flex flex-col items-center gap-2 text-base-content/50">
              <MousePointerClick className="size-6" aria-hidden />
              Pick a Run
            </p>
          )}
        </section>
      </main>
    </div>
  )
}
