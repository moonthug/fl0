import { GitCompareArrows, MousePointerClick, TriangleAlert } from "lucide-react"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { RunCanvas } from "../components/RunCanvas.tsx"
import { RunCompare } from "../components/RunCompare.tsx"
import { RunList, SIDE_BADGE } from "../components/RunList.tsx"
import { api, type FlowSummary } from "../lib/api.ts"
import { useRuns } from "../lib/useRuns.ts"

// The Runs page: the list of Runs on the left, the picked Run on its Flow's canvas on the right.
// nav is the header's folder badge and its Flows and Runs tabs, which the app shell owns.
// compare is two Runs in the URL to show side by side instead of the list.
type Props = {
  runId?: string
  compare?: [string, string]
  onSelect(runId: string | undefined): void
  onCompare(ids: [string, string] | undefined): void
  nav: ReactNode
}

export function RunsPage({ runId, compare, onSelect, onCompare, nav }: Props) {
  const { runs, loading, error, refresh, more, loadingMore, loadMore, include } = useRuns()
  const [flows, setFlows] = useState<FlowSummary[]>([])
  const [ticked, setTicked] = useState<string[]>([])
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

      {compare
        ? <RunCompare key={compare.join("/")} ids={compare} onClose={() => onCompare(undefined)} />
        : <main className="flex min-h-0 flex-1">
        {loading
          ? <aside className="grid w-80 shrink-0 place-items-center border-r border-base-300 bg-base-200" aria-label="Runs"><span className="loading loading-spinner" /></aside>
          : <RunList runs={runs} flowNames={flowNames} selected={run?.id} onSelect={onSelect} onStopped={refresh} ticked={ticked} onTick={tick} header={header} more={more} loadingMore={loadingMore} onMore={loadMore} />}
        <section className="flex min-w-0 flex-1">
          {run && <RunCanvas key={run.id} run={run} />}
          {!run && !loading && (
            <p className="m-auto flex flex-col items-center gap-2 text-base-content/50">
              <MousePointerClick className="size-6" aria-hidden />
              Pick a Run
            </p>
          )}
        </section>
      </main>}
    </div>
  )
}
