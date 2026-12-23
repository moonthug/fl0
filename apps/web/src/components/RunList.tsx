import { CircleAlert, CircleCheck, CircleStop, CircleUser, CircleX, Inbox, ScrollText, X } from "lucide-react"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { flowsOf, groupRuns, periodStart, runDurationMs, timeAgo } from "../lib/runList.ts"
import { logsHref, type RunsFilter } from "../lib/route.ts"
import type { RunSummary } from "../lib/runLog.ts"
import { formatDuration } from "../lib/duration.ts"
import { RetryButton } from "./RetryButton.tsx"
import { SpendMeter } from "./SpendMeter.tsx"
import { StopRunButton } from "./StopRunButton.tsx"
import { usd } from "../lib/useLimits.ts"

export type RunListProps = {
  runs: RunSummary[]
  // Flow names by id, for a Run's line; the id shows when its Flow is not listed.
  flowNames: Record<string, string>
  selected?: string
  onSelect(runId: string): void
  // A Run was stopped from its row, so the page can read the list again at once.
  onStopped?: () => void
  // The Flow, and the way its Runs ended, that the list is narrowed to.
  filter?: RunsFilter
  onFilter?(filter: RunsFilter | undefined): void
  // Runs ticked to compare, A first; without onTick the rows have no checkbox.
  ticked?: string[]
  onTick?: (runId: string) => void
  // Above the list, such as the Compare bar.
  header?: ReactNode
  // The server holds older Runs than those given; onMore reads the next page of them.
  more?: boolean
  loadingMore?: boolean
  onMore?: () => void
}

const PAGE = 50

// The Runs page's left column: in progress first, then ended.
export function RunList({ runs, flowNames, selected, onSelect, onStopped, filter, onFilter, ticked = [], onTick, header, more = false, loadingMore = false, onMore }: RunListProps) {
  const { flow = "", ending, days } = filter ?? {}
  const [limit, setLimit] = useState(PAGE)
  // The picked Flow is always offered, though none of its Runs may be read yet, or ever have been.
  const flows = useMemo(() => {
    const known = flowsOf(runs, flowNames)

    return !flow || known.some(f => f.id === flow) ? known : [...known, { id: flow, name: flowNames[flow] ?? flow }]
  }, [runs, flowNames, flow])
  const { active, ended } = useMemo(() => {
    const since = periodStart(days, Date.now()) ?? -Infinity

    return groupRuns(runs.filter(r => (!flow || r.flowId === flow) && (!ending || r.ending === ending) && Date.parse(r.startedAt) >= since))
  }, [runs, flow, ending, days])
  useEffect(() => setLimit(PAGE), [flow, ending, days])
  // Each second while a Run is going, so its duration counts up; otherwise only "3m ago" needs to move.
  const now = useNow(active.length ? 1000 : 30_000)

  const row = (run: RunSummary) => (
    <li key={run.id}>
      <RunRow run={run} flowName={flowNames[run.flowId] ?? run.flowId} selected={run.id === selected} now={now} onSelect={onSelect} onStopped={onStopped} tick={onTick && { side: ticked.indexOf(run.id), onTick }} />
    </li>
  )

  return (
    <aside className="flex w-80 shrink-0 flex-col border-r border-base-300 bg-base-200" aria-label="Runs">
      {(flows.length > 1 || flow) && (
        <div className="border-b border-base-300 p-2">
          <select
            className="select select-sm w-full"
            value={flow}
            onChange={e => onFilter?.(e.target.value ? { flow: e.target.value } : undefined)}
            aria-label="Flow"
          >
            <option value="">All Flows</option>
            {flows.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          {ending && (
            <button type="button" className="badge badge-error badge-soft mt-2 max-w-full cursor-pointer gap-1" onClick={() => onFilter?.({ flow })} title="Show every ending">
              <span className="truncate first-letter:uppercase">{ending}</span>{days && days !== "all" && <span className="shrink-0">· {days} days</span>}<X className="size-3 shrink-0" aria-hidden />
            </button>
          )}
        </div>
      )}
      {header}

      {runs.length === 0 ? (
        <div className="grid flex-1 place-items-center p-4 text-sm text-base-content/50">
          <span className="flex flex-col items-center gap-2"><Inbox className="size-6" aria-hidden />No Runs yet</span>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Section title="In progress" count={active.length}>
            {active.length ? <ul>{active.map(row)}</ul> : <p className="px-3 pb-2 text-sm text-base-content/50">No Runs in progress</p>}
          </Section>
          <Section title="Ended" count={ended.length}>
            <ul>{ended.slice(0, limit).map(row)}</ul>
            {(ended.length > limit || (more && onMore)) && (
              <div className="p-2">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-block"
                  disabled={loadingMore}
                  onClick={() => {
                    // Shown from what is held first, and read from the server only once that runs out.
                    if (ended.length < limit + PAGE && more) onMore?.()
                    setLimit(l => l + PAGE)
                  }}
                >
                  {loadingMore ? <span className="loading loading-spinner loading-xs" aria-label="Loading more Runs" /> : "Show more"}
                </button>
              </div>
            )}
          </Section>
        </div>
      )}
    </aside>
  )
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="sticky top-0 z-10 flex items-center justify-between bg-base-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-base-content/60">
        {title}
        <span className="badge badge-sm badge-ghost">{count}</span>
      </h2>
      {children}
    </section>
  )
}

type Tick = { side: number; onTick(runId: string): void }

// Full class strings, so Tailwind sees them whole; A and B keep the colours the compare view gives them.
export const SIDE_BADGE = ["badge badge-xs badge-primary font-mono", "badge badge-xs badge-secondary font-mono"] as const

function RunRow({ run, flowName, selected, now, onSelect, onStopped, tick }: { run: RunSummary; flowName: string; selected: boolean; now: number; onSelect(runId: string): void; onStopped?: () => void; tick?: Tick }) {
  const title = run.subject ?? flowName
  const duration = runDurationMs(run, now)
  const details = [
    run.subject ? flowName : undefined,
    `v${run.flowVersion}`,
    timeAgo(run.startedAt, now),
    duration === undefined ? undefined : formatDuration(duration),
    // Who stopped it; other reasons are long, and the Run's own view shows them.
    run.status === "stopped" ? run.reason : undefined,
  ].filter(Boolean)

  return (
    // A div, not one button: the Stop button sits beside the one that selects the Run, as a button can't hold another.
    <div
      // The selected Run keeps a primary edge, so it stands out from a hovered one.
      className={selected
        ? "flex items-center gap-1 border-l-2 border-primary bg-base-300 pr-2"
        : "flex items-center gap-1 border-l-2 border-transparent pr-2 hover:bg-base-300/60"}
    >
      {tick && (
        <input
          type="checkbox"
          className="checkbox checkbox-sm checkbox-secondary ml-3"
          data-tick={run.id}
          checked={tick.side >= 0}
          onChange={() => tick.onTick(run.id)}
          aria-label={`Tick ${run.subject ?? run.id} to compare`}
        />
      )}
      <button
        type="button"
        className="flex min-w-0 flex-1 items-start gap-2 py-2 pl-3 text-left"
        data-run={run.id}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(run.id)}
      >
        <StatusMark status={run.status} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm" title={title}>{title}</span>
          <span className="flex items-center gap-1 truncate text-xs text-base-content/50" title={new Date(run.startedAt).toLocaleString()}>
            {tick && tick.side >= 0 && <span className={SIDE_BADGE[tick.side]} data-tick-label={run.id}>{tick.side ? "B" : "A"}</span>}
            <span className="block truncate">{details.join(" · ")}</span>
          </span>
          <RunSpend run={run} />
        </span>
      </button>
      <a className="btn btn-ghost btn-xs btn-square" href={logsHref({ run: run.id })} data-logs={run.id} aria-label={`Logs for ${title}`} title="Logs">
        <ScrollText className="size-3.5" aria-hidden />
      </a>
      <StopRunButton run={run} flowName={flowName} onStopped={onStopped} />
      <RetryButton run={run} />
    </div>
  )
}

// What the Run has spent of the limit in force, from its summary, which each poll brings afresh; nothing without a budget.
function RunSpend({ run }: { run: RunSummary }) {
  const { spentUsd, budgetUsd, flowBudgetUsd } = run
  if (spentUsd === undefined || budgetUsd === undefined) return null
  const near = budgetUsd > 0 && spentUsd / budgetUsd >= 0.9

  return (
    <span className="mt-1.5 flex items-center gap-3">
      <span className="min-w-0 flex-1"><SpendMeter spentUsd={spentUsd} limitUsd={budgetUsd} flowUsd={flowBudgetUsd} size="row" /></span>
      <span className={near ? "shrink-0 font-mono text-xs text-error" : "shrink-0 font-mono text-xs text-base-content/60"}>{usd(spentUsd)} / {usd(budgetUsd)}</span>
    </span>
  )
}

// Full class strings, so Tailwind sees them whole.
const MARK = "mt-0.5 size-4 shrink-0"

function StatusMark({ status }: { status: string }) {
  const label = { role: "img", "aria-label": status } as const

  switch (status) {
    case "running": return <span className="loading loading-spinner mt-0.5 size-4 shrink-0 text-info" {...label} />
    // A person's turn, so it takes the one colour that asks for attention.
    case "waiting": return <CircleUser className={`${MARK} text-warning`} {...label} />
    case "succeeded": return <CircleCheck className={`${MARK} text-success`} {...label} />
    case "failed": return <CircleX className={`${MARK} text-error`} {...label} />
    case "stuck": return <CircleAlert className={`${MARK} text-base-content/50`} {...label} />
    default: return <CircleStop className={`${MARK} text-base-content/50`} {...label} />
  }
}

function useNow(tickMs: number): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), tickMs)

    return () => clearInterval(timer)
  }, [tickMs])

  return now
}
