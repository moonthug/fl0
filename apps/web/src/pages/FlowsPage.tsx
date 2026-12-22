import type { ReactNode } from "react"
import { FlowDetail } from "../components/FlowDetail.tsx"
import { FlowTable } from "../components/FlowTable.tsx"
import { useCatalog } from "../lib/catalog.ts"
import { listFlows, matches } from "../lib/flowStats.ts"
import { DEFAULT_SORT, type FlowsView, type Period, type SortKey } from "../lib/route.ts"
import { useFlowStats } from "../lib/useFlowStats.ts"

const PERIOD_LABELS: { days: Period; label: string }[] = [{ days: "7", label: "7 days" }, { days: "30", label: "30 days" }, { days: "all", label: "All" }]

// The home page: every Flow with its switch and how it is doing, and the picked one's figures. view is the URL's, so a view is a link.
export function FlowsPage({ view, onView, nav }: { view: FlowsView; onView(view: FlowsView): void; nav: ReactNode }) {
  const days = view.days ?? "30"
  const { stats, broken, error, setEnabled } = useFlowStats(days)
  const outputs = useCatalog()

  const rows = listFlows(stats ?? [], view)
  // A Flow named in the URL stays in the panel while a search hides its row; otherwise the first row's shows.
  const picked = stats?.find(f => f.id === view.flow) ?? rows[0]

  function onSort(sort: SortKey) {
    const reverse = sort === (view.sort ?? DEFAULT_SORT) && !view.reverse
    onView({ ...view, sort, reverse })
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-base-300 bg-base-200 px-4 py-2.5">
        <span className="text-xl font-extrabold tracking-tight">fl0</span>
        {nav}
        <div role="group" aria-label="Period" className="join">
          {PERIOD_LABELS.map(p => (
            <button
              key={p.days}
              type="button"
              className={p.days === days ? "btn join-item btn-sm border-base-300 bg-base-300 font-normal" : "btn join-item btn-sm border-base-300 bg-transparent font-normal text-base-content/60"}
              aria-pressed={p.days === days}
              onClick={() => onView({ ...view, days: p.days })}
            >
              {p.label}
            </button>
          ))}
        </div>
        <input type="search" className="input ml-auto w-full max-w-[260px] text-base" aria-label="Find a Flow" placeholder="Find a Flow" value={view.q ?? ""} onChange={e => onView({ ...view, q: e.target.value })} />
      </header>

      {error && <div role="alert" className="alert alert-error alert-soft mx-4 mt-2 py-2 text-sm">{error}</div>}

      {!stats && !error && <main className="grid flex-1 place-items-center"><span className="loading loading-spinner" aria-label="Loading the Flows" /></main>}

      {/* Side by side each half scrolls alone; stacked, the page scrolls as one. */}
      {stats && (
        <main className="min-h-0 flex-1 overflow-y-auto min-[1180px]:grid min-[1180px]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] min-[1180px]:overflow-hidden">
          <div className="min-w-0 min-[1180px]:overflow-y-auto">
            <FlowTable rows={rows} all={stats} broken={broken.filter(f => matches(f, view.q))} view={view} picked={picked?.id} onPick={flow => onView({ ...view, flow })} onSort={onSort} onSwitch={setEnabled} />
          </div>
          <div className="min-w-0 border-t border-base-300 bg-base-200 min-[1180px]:overflow-y-auto min-[1180px]:border-t-0 min-[1180px]:border-l">
            {picked && <FlowDetail key={picked.id} flow={picked} days={days} outputs={outputs} />}
          </div>
        </main>
      )}
    </div>
  )
}
