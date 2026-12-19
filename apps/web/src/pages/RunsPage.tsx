import { MousePointerClick } from "lucide-react"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { RunCanvas } from "../components/RunCanvas.tsx"
import { RunList } from "../components/RunList.tsx"
import { api, type FlowSummary } from "../lib/api.ts"
import { useRuns } from "../lib/useRuns.ts"

// The Runs page: the list of Runs on the left, the picked Run on its Flow's canvas on the right.
// nav is the header's folder badge and its Flows and Runs tabs, which the app shell owns.
export function RunsPage({ runId, onSelect, nav }: { runId?: string; onSelect(runId: string | undefined): void; nav: ReactNode }) {
  const { runs, loading, error, refresh } = useRuns()
  const [flows, setFlows] = useState<FlowSummary[]>([])

  useEffect(() => {
    // Without the names a Run's line shows its Flow's id, and the Runs error already says the server is away.
    api.flows().then(setFlows).catch(() => {})
  }, [])

  const flowNames = useMemo(() => Object.fromEntries(flows.map(f => [f.id, f.name])), [flows])
  const run = runs.find(r => r.id === runId)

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
          : <RunList runs={runs} flowNames={flowNames} selected={run?.id} onSelect={onSelect} onStopped={refresh} />}
        <section className="flex min-w-0 flex-1">
          {run && <RunCanvas key={run.id} run={run} />}
          {!run && !loading && (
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
