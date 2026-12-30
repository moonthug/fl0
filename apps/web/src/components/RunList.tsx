import { CircleAlert, CircleCheck, CircleStop, CircleUser, CircleX, GitCompareArrows, Inbox, LoaderCircle, RotateCcw, Search, SearchX, X, type LucideIcon } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { cronText } from "../lib/flowStats.ts"
import { clockTime, flowsOf, groupRuns, isActive, matchesRun, runDurationMs, timeAgo } from "../lib/runList.ts"
import { RUN_STATUSES, type Period, type RunsFilter, type RunStatusFilter } from "../lib/route.ts"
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
  // What the list is narrowed to.
  filter?: RunsFilter
  onFilter?(filter: RunsFilter | undefined): void
  // Runs ticked to compare, A first; without onTick the rows have no checkbox.
  ticked?: string[]
  onTick?: (runId: string) => void
  // Whether Runs are being picked to compare, and the switch for it; without onCompare there is no button.
  comparing?: boolean
  onCompare?: () => void
  // Above the list, such as the Compare bar.
  header?: ReactNode
  // The server holds older Runs than those given; onMore reads the next page of them.
  more?: boolean
  loadingMore?: boolean
  onMore?: () => void
}

const PAGE = 50

// The Runs page's left column: in progress first, then ended.
export function RunList({ runs, flowNames, selected, onSelect, onStopped, filter, onFilter, ticked = [], onTick, comparing = false, onCompare, header, more = false, loadingMore = false, onMore }: RunListProps) {
  const { flow = "", ending, days, find, status } = filter ?? {}
  const narrowed = Boolean(flow || ending || find || status?.length || (days && days !== "all"))
  const [limit, setLimit] = useState(PAGE)
  // The picked Flow is always offered, though none of its Runs may be read yet, or ever have been.
  const flows = useMemo(() => {
    const known = flowsOf(runs, flowNames)

    return !flow || known.some(f => f.id === flow) ? known : [...known, { id: flow, name: flowNames[flow] ?? flow }]
  }, [runs, flowNames, flow])
  const statuses = status?.join()
  const { active, ended } = useMemo(() => {
    const matches = matchesRun({ flow, ending, days, find, status }, flowNames, Date.now())

    return groupRuns(runs.filter(matches))
  }, [runs, flowNames, flow, ending, days, find, statuses])
  useEffect(() => setLimit(PAGE), [flow, ending, days, find, statuses])
  // Each second while a Run is going, so its duration counts up; otherwise only "3m ago" needs to move.
  const now = useNow(active.length ? 1000 : 30_000)

  const row = (run: RunSummary) => (
    <li key={run.id}>
      <RunRow run={run} flowName={flowNames[run.flowId] ?? run.flowId} selected={run.id === selected} now={now} onSelect={onSelect} onStopped={onStopped} tick={onTick && { side: ticked.indexOf(run.id), onTick }} />
    </li>
  )

  return (
    <aside className="flex w-110 max-w-[40vw] shrink-0 flex-col border-r border-base-300 bg-base-200" aria-label="Runs">
      {(runs.length > 0 || narrowed) && (
        <Filters filter={filter} flows={flows} onFilter={onFilter} comparing={comparing} onCompare={onCompare} />
      )}
      {header}

      {runs.length === 0 && !narrowed ? (
        <div className="grid flex-1 place-items-center p-4 text-sm text-base-content/50">
          <span className="flex flex-col items-center gap-2"><Inbox className="size-6" aria-hidden />No Runs yet</span>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {(active.length > 0 || !narrowed) && (
            <Section title="In progress" count={active.length}>
              {active.length ? <ul>{active.map(row)}</ul> : <p className="px-3 pb-2 text-sm text-base-content/50">No Runs in progress</p>}
            </Section>
          )}
          <Section title="Ended" count={ended.length} loading={narrowed && loadingMore}>
            <ul>{ended.slice(0, limit).map(row)}</ul>
            {narrowed && !ended.length && !loadingMore && !more && (
              <p className="flex flex-col items-center gap-2 px-3 py-8 text-sm text-base-content/50"><SearchX className="size-6" aria-hidden />No Runs match</p>
            )}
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

const STATUS_ICON: Record<RunStatusFilter, { icon: LucideIcon; name: string; on: string }> = {
  running: { icon: LoaderCircle, name: "In progress", on: "text-info" },
  succeeded: { icon: CircleCheck, name: "Succeeded", on: "text-success" },
  failed: { icon: CircleX, name: "Failed", on: "text-error" },
  stuck: { icon: CircleAlert, name: "Stuck", on: "text-warning" },
  stopped: { icon: CircleStop, name: "Stopped", on: "text-base-content" },
}

const PERIODS: { days: Period; name: string }[] = [{ days: "all", name: "Any time" }, { days: "7", name: "Last 7 days" }, { days: "30", name: "Last 30 days" }]

// Long enough that typing a word asks the server once.
const TYPING_MS = 250

type FiltersProps = { filter?: RunsFilter; flows: { id: string; name: string }[]; onFilter?(filter: RunsFilter | undefined): void; comparing: boolean; onCompare?: () => void }

// Search, statuses, Flow and period above the list, each kept in the URL.
function Filters({ filter = {}, flows, onFilter, comparing, onCompare }: FiltersProps) {
  const { flow = "", ending, days, find, status = [] } = filter
  const set = (change: Partial<RunsFilter>) => {
    const { flow, ending, days, find, status } = { ...filter, ...change }
    const next: RunsFilter = { ...(flow && { flow, ...(ending && { ending }) }), ...(days && days !== "all" && { days }), ...(find && { find }), ...(status?.length && { status }) }
    onFilter?.(Object.keys(next).length ? next : undefined)
  }
  const toggle = (s: RunStatusFilter) => set({ status: RUN_STATUSES.filter(x => (x === s ? !status.includes(s) : status.includes(x))) })

  return (
    <div className="flex flex-col gap-2 border-b border-base-300 p-2">
      <div className="flex gap-2">
        <Find value={find ?? ""} onChange={find => set({ find })} />
        {onCompare && (
          <button type="button" className={comparing ? "btn btn-sm btn-square btn-primary btn-soft" : "btn btn-sm btn-square btn-ghost"} aria-pressed={comparing} aria-label="Pick Runs to compare" title="Pick two Runs to compare" onClick={onCompare}>
            <GitCompareArrows className="size-4" aria-hidden />
          </button>
        )}
      </div>

      <div role="group" aria-label="Status" className="join w-full">
        {RUN_STATUSES.map(s => {
          const { icon: Icon, name, on } = STATUS_ICON[s]
          const picked = status.includes(s)

          return (
            <button key={s} type="button" className={picked ? "btn btn-sm join-item flex-1 bg-base-300" : "btn btn-sm btn-ghost join-item flex-1 border-base-300"} aria-pressed={picked} aria-label={name} title={name} onClick={() => toggle(s)}>
              <Icon className={picked || !status.length ? `size-4 ${on}` : "size-4 text-base-content/40"} aria-hidden />
            </button>
          )
        })}
      </div>

      <div className="flex gap-2">
        {(flows.length > 1 || flow) && (
          <select className="select select-sm min-w-0 flex-1" value={flow} onChange={e => set({ flow: e.target.value, ending: undefined })} aria-label="Flow">
            <option value="">All Flows</option>
            {flows.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
        <select className="select select-sm min-w-0 flex-1" value={days ?? "all"} onChange={e => set({ days: e.target.value as Period })} aria-label="Period">
          {PERIODS.map(p => <option key={p.days} value={p.days}>{p.name}</option>)}
        </select>
      </div>

      {ending && (
        <button type="button" className="badge badge-error badge-soft max-w-full cursor-pointer gap-1" onClick={() => set({ ending: undefined })} title="Show every ending">
          <span className="truncate first-letter:uppercase">{ending}</span><X className="size-3 shrink-0" aria-hidden />
        </button>
      )}
    </div>
  )
}

function Find({ value, onChange }: { value: string; onChange(value: string): void }) {
  const [text, setText] = useState(value)
  // Followed when the URL changes from elsewhere, such as back or a link, but not while a word is being typed.
  useEffect(() => setText(t => (t.trim() === value ? t : value)), [value])
  const latest = useRef(onChange)
  latest.current = onChange
  useEffect(() => {
    if (text.trim() === value) return
    const timer = setTimeout(() => latest.current(text.trim()), TYPING_MS)

    return () => clearTimeout(timer)
  }, [text])

  return (
    <label className="input input-sm min-w-0 flex-1">
      <Search className="size-4 shrink-0 opacity-50" aria-hidden />
      <input type="search" aria-label="Find a Run" placeholder="Find a Run" value={text} onChange={e => setText(e.target.value)} />
    </label>
  )
}

// loading says the count is of the Runs held so far, with more on their way.
function Section({ title, count, loading = false, children }: { title: string; count: number; loading?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="sticky top-0 z-10 flex items-center justify-between bg-base-200 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-base-content/60">
        {title}
        <span className="flex items-center gap-1.5">
          {loading && <span className="loading loading-spinner loading-xs" role="status" aria-label="Reading more Runs" />}
          <span className="badge badge-sm badge-ghost">{count}</span>
        </span>
      </h2>
      {children}
    </section>
  )
}

type Tick = { side: number; onTick(runId: string): void }

// Full class strings, so Tailwind sees them whole; A and B keep the colours the compare view gives them.
export const SIDE_BADGE = ["badge badge-xs badge-primary font-mono", "badge badge-xs badge-secondary font-mono"] as const

function RunRow({ run, flowName, selected, now, onSelect, onStopped, tick }: { run: RunSummary; flowName: string; selected: boolean; now: number; onSelect(runId: string): void; onStopped?: () => void; tick?: Tick }) {
  // A scheduled Run is about nothing but its Flow, so its schedule goes below, in words.
  const cron = run.subject?.startsWith("cron ") ? run.subject.slice("cron ".length) : undefined
  const title = cron ? flowName : run.subject ?? flowName
  const duration = runDurationMs(run, now)
  const details = [
    cron ? cronText(cron) : run.subject ? flowName : undefined,
    `v${run.flowVersion}`,
    duration === undefined ? undefined : formatDuration(duration),
    // Who stopped it; other reasons are long, and the Run's own view shows them.
    run.status === "stopped" ? run.reason : undefined,
  ].filter(Boolean)
  const going = isActive(run)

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
          <span className="flex items-baseline gap-3">
            <span className="block min-w-0 flex-1 truncate text-sm" title={title}>{title}</span>
            {!going && run.spentUsd ? <span className="shrink-0 font-mono text-xs">{usd(run.spentUsd)}</span> : null}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-base-content/70">
            {tick && tick.side >= 0 && <span className={SIDE_BADGE[tick.side]} data-tick-label={run.id}>{tick.side ? "B" : "A"}</span>}
            <span className="block min-w-0 truncate">{details.join(" · ")}</span>
            {/* A stopped Run already says who stopped it, and "other" says nothing. */}
            {run.ending && run.ending !== "other" && run.status !== "stopped" && !going && <span className="min-w-0 truncate text-error first-letter:uppercase" title={run.reason} data-ending>{run.ending}</span>}
            {run.retries ? <span className="ml-auto flex shrink-0 items-center gap-1 text-warning" title={`Retried ${run.retries} ${run.retries === 1 ? "time" : "times"}`} data-retries><RotateCcw className="size-3" aria-hidden />{run.retries}</span> : null}
          </span>
          <span className="mt-0.5 flex gap-4 text-xs text-base-content/60" data-times>
            <When name="Started" at={run.startedAt} now={now} />
            {run.lastEventAt && <When name="Last event" at={run.lastEventAt} now={now} />}
          </span>
          {going && <RunSpend run={run} />}
        </span>
      </button>
      <StopRunButton run={run} flowName={flowName} onStopped={onStopped} />
      <RetryButton run={run} />
    </div>
  )
}

function When({ name, at, now }: { name: string; at: string; now: number }) {
  return (
    <span className="truncate" title={`${new Date(at).toLocaleString()}, ${timeAgo(at, now)}`}>
      {name} <time dateTime={at} className="tabular-nums text-base-content/80">{clockTime(at, now)}</time>
    </span>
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
