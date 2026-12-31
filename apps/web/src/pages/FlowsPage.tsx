import { useEffect, useState, type ReactNode } from "react"
import { FlowDetail } from "../components/FlowDetail.tsx"
import { FlowTable } from "../components/FlowTable.tsx"
import { PageHeader } from "../components/PageHeader.tsx"
import { api, type AgentSlotsInUse } from "../lib/api.ts"
import { useCatalog } from "../lib/catalog.ts"
import { listFlows, matches } from "../lib/flowStats.ts"
import { DEFAULT_SORT, type FlowsView, type Period, type SortKey } from "../lib/route.ts"
import { useFlowStats } from "../lib/useFlowStats.ts"

const PERIOD_LABELS: { days: Period; label: string }[] = [{ days: "7", label: "7 days" }, { days: "30", label: "30 days" }, { days: "all", label: "All" }]

// The home page: every Flow with its switch and how it is doing, and the picked one's figures. view is the URL's, so a view is a link.
export function FlowsPage({ view, onView, nav }: { view: FlowsView; onView(view: FlowsView): void; nav: ReactNode }) {
  const days = view.days ?? "30"
  const { stats, broken, summaries, error, setEnabled } = useFlowStats(days)
  const outputs = useCatalog()

  const rows = listFlows(stats ?? [], view)
  // The panel shows only while a Flow is picked, and keeps it while a search hides its row.
  const picked = stats?.find(f => f.id === view.flow)

  function onSort(sort: SortKey) {
    const reverse = sort === (view.sort ?? DEFAULT_SORT) && !view.reverse
    onView({ ...view, sort, reverse })
  }

  return (
    <div className="flex h-screen flex-col">
      <PageHeader
        nav={nav}
        end={<input type="search" className="input input-sm w-[260px] min-w-0" aria-label="Find a Flow" placeholder="Find a Flow" value={view.q ?? ""} onChange={e => onView({ ...view, q: e.target.value })} />}
      >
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
        <AgentSlotsBadge />
      </PageHeader>

      {error && <div role="alert" className="alert alert-error alert-soft mx-4 mt-2 py-2 text-sm">{error}</div>}

      {!stats && !error && <main className="grid flex-1 place-items-center"><span className="loading loading-spinner" aria-label="Loading the Flows" /></main>}

      {/* Side by side each half scrolls alone; stacked, the page scrolls as one. */}
      {stats && (
        <main className={`min-h-0 flex-1 overflow-y-auto min-[1180px]:grid min-[1180px]:overflow-hidden ${picked ? "min-[1180px]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]" : ""}`}>
          <div className="min-w-0 min-[1180px]:overflow-y-auto">
            <FlowTable rows={rows} summaries={summaries} all={stats} broken={broken.filter(f => matches(f, view.q))} view={view} picked={picked?.id} onPick={flow => onView({ ...view, flow })} onSort={onSort} onSwitch={setEnabled} />
          </div>
          {picked && (
            <div className="min-w-0 border-t border-base-300 bg-base-200 min-[1180px]:overflow-y-auto min-[1180px]:border-t-0 min-[1180px]:border-l">
              <FlowDetail key={picked.id} flow={picked} days={days} outputs={outputs} onClose={() => onView({ ...view, flow: undefined })} />
            </div>
          )}
        </main>
      )}
    </div>
  )
}

// How often the slots in use are read again, since agents start and end without the page hearing of it.
const SLOTS_EVERY_MS = 5000

// The folder's agent slots in use out of fl0.yaml's max, and each Provider's that has a cap; nothing when there's no limit.
function AgentSlotsBadge() {
  const [slots, setSlots] = useState<AgentSlotsInUse>()
  useEffect(() => {
    let live = true
    const read = () => api.agentSlots().then(s => live && setSlots(s), () => {})
    void read()
    const timer = setInterval(read, SLOTS_EVERY_MS)

    return () => {
      live = false
      clearInterval(timer)
    }
  }, [])
  const capped = Object.entries(slots?.byProvider ?? {}).filter(([, p]) => p.max !== undefined)
  // A Provider's cap alone still limits the folder, so only no limit at all hides the badge.
  if (!slots || (slots.max === undefined && capped.length === 0)) return null
  const label = [...(slots.max === undefined ? [] : [`${slots.inUse} / ${slots.max}`]), ...capped.map(([id, p]) => `${id} ${p.inUse} / ${p.max}`)].join(" · ")
  const title = slots.holders.length ? `Held by ${slots.holders.map(h => `${h.nodeId} in ${h.runId} (${h.flowId})`).join(", ")}` : "No agent running"

  return (
    <span aria-label="Agent slots" title={title} className="ml-3 text-sm text-base-content/70 tabular-nums">
      Agent slots {label}
    </span>
  )
}
