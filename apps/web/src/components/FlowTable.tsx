import { ArrowDown, ArrowUp, TriangleAlert } from "lucide-react"
import { useMemo } from "react"
import { sparkOptions } from "../lib/flowCharts.ts"
import { activity, dollars, percent, ratingOf, shortTime, successRate, triggerChip, type Rating, type TriggerKind } from "../lib/flowStats.ts"
import type { FlowStats, FlowSummary } from "../lib/api.ts"
import { DEFAULT_SORT, formatRoute, type FlowsView, type SortKey } from "../lib/route.ts"
import { Chart } from "./Chart.tsx"
import { SubflowMark } from "./SubflowMark.tsx"

type Props = {
  // The Flows shown, already searched and sorted.
  rows: FlowStats[]
  // Every Flow, so the sparklines keep one time axis whatever the search finds.
  all: FlowStats[]
  // Flows whose files don't validate, which have no figures and can't run.
  broken: FlowSummary[]
  // What /api/flows says of each Flow: a Subflow's inputs, outputs and the Flows that use it.
  summaries?: FlowSummary[]
  view: FlowsView
  picked?: string
  onPick(id: string): void
  onSort(sort: SortKey): void
  onSwitch(id: string, enabled: boolean): void
}

// Full class strings, so Tailwind sees them whole.
const TRIGGER_CHIP: Record<TriggerKind, string> = {
  cron: "rounded-full bg-base-300 px-[7px] py-0.5 text-xs whitespace-nowrap text-warning",
  adapter: "rounded-full bg-base-300 px-[7px] py-0.5 text-xs whitespace-nowrap text-secondary",
  manual: "rounded-full bg-base-300 px-[7px] py-0.5 text-xs whitespace-nowrap text-base-content/60",
}

// Off, as fl0 switched it after failed Runs in a row (ADR 0034).
const PAUSED_SWITCH = "relative h-[22px] w-[38px] shrink-0 cursor-pointer appearance-none rounded-full bg-error/30 transition-colors before:absolute before:top-[3px] before:left-[3px] before:size-4 before:rounded-full before:bg-error before:transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none motion-reduce:before:transition-none"
const SWITCH = "relative h-[22px] w-[38px] shrink-0 cursor-pointer appearance-none rounded-full bg-base-300 transition-colors before:absolute before:top-[3px] before:left-[3px] before:size-4 before:rounded-full before:bg-base-content/45 before:transition-transform checked:bg-primary/35 checked:before:translate-x-4 checked:before:bg-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none motion-reduce:before:transition-none"

const HEAD = "px-[7px] py-2.5 text-[13px] font-semibold whitespace-nowrap text-base-content/60 sm:px-[9px]"
const CELL = "px-[7px] py-2.5 align-middle sm:px-[9px]"
// The columns a phone leaves out, so the ones that matter most need no scrolling.
const WIDE_ONLY = "max-sm:hidden"

const RATE_FILL: Record<Rating, string> = { good: "block h-full bg-success", fair: "block h-full bg-warning", poor: "block h-full bg-error" }

// The Flows page's list: a row for each Flow with its switch and how it is doing; only this box scrolls sideways.
export function FlowTable({ rows, all, broken, summaries = [], view, picked, onPick, onSort, onSwitch }: Props) {
  const { days, bars } = activity(all)
  const flows = rows.filter(f => f.kind !== "subflow")
  const subflows = rows.filter(f => f.kind === "subflow")
  const summaryOf = new Map(summaries.map(s => [s.id, s]))
  const row = (flow: FlowStats) => <FlowRow key={flow.id} flow={flow} summary={summaryOf.get(flow.id)} bars={bars.get(flow.id) ?? []} days={days} picked={flow.id === picked} onPick={onPick} onSwitch={onSwitch} />
  const head = (sort: SortKey, label: string, className = "") => <SortHead sort={sort} label={label} className={className} view={view} onSort={onSort} />

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[13px] tabular-nums sm:text-base">
        <thead>
          <tr className="border-b border-base-300">
            <th scope="col" className={`${HEAD} text-left`}><span className="max-sm:sr-only">On</span></th>
            {head("name", "Flow", "text-left")}
            <th scope="col" className={`${HEAD} ${WIDE_ONLY} text-left`}>Runs per day</th>
            {head("runs", "Runs", "text-right")}
            {head("success", "Success", "text-right")}
            {head("time", "Median time", `${WIDE_ONLY} text-right`)}
            {head("cost", "Avg cost", "text-right")}
          </tr>
        </thead>
        <tbody>
          {flows.map(row)}
          {broken.map(flow => (
            <tr key={flow.id} data-broken={flow.id} className="border-b border-base-300">
              <td className={`${CELL} pl-4`}><TriangleAlert className="size-5 text-error" aria-hidden /></td>
              <td className={CELL} colSpan={6}>
                <a className="font-semibold hover:underline" href={formatRoute({ page: "editor", flowId: flow.id })}>{flow.name}</a>
                <span className="block text-[13px] text-error">not valid</span>
              </td>
            </tr>
          ))}
          {subflows.length > 0 && (
            // In the same table as the Flows, so the columns line up.
            <tr data-group="subflows" className="border-b border-base-300 bg-base-200/60">
              <td colSpan={7} className="px-[9px] pt-4 pb-2">
                <span className="flex items-center gap-2 text-[13px]">
                  <SubflowMark />
                  <span className="font-semibold">Subflows</span>
                  <span className="rounded-full bg-base-300 px-1.5 text-xs text-base-content/70">{subflows.length}</span>
                  <span className="text-base-content/60">run only by another Flow's subflow Node</span>
                </span>
              </td>
            </tr>
          )}
          {subflows.map(row)}
          {rows.length + broken.length === 0 && (
            <tr><td colSpan={7} className="px-2.5 py-10 text-center text-base-content/60">{all.length ? <>No Flow matches “{view.q?.trim()}”.</> : "No Flows yet."}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

function SortHead({ sort, label, className, view, onSort }: { sort: SortKey; label: string; className: string; view: FlowsView; onSort(sort: SortKey): void }) {
  const active = (view.sort ?? DEFAULT_SORT) === sort
  // Names run from A and figures from the largest, until turned round.
  const ascending = (sort === "name") !== Boolean(view.reverse)
  const Arrow = ascending ? ArrowUp : ArrowDown

  return (
    <th scope="col" className={`${HEAD} ${className}`} aria-sort={active ? (ascending ? "ascending" : "descending") : undefined}>
      <button type="button" className="inline-flex cursor-pointer items-center gap-0.5 hover:text-base-content" onClick={() => onSort(sort)}>
        {label}
        {active && <Arrow className="size-3.5 text-primary" aria-hidden />}
      </button>
    </th>
  )
}

function FlowRow({ flow, summary, bars, days, picked, onPick, onSwitch }: { flow: FlowStats; summary?: FlowSummary; bars: number[]; days: number; picked: boolean; onPick(id: string): void; onSwitch(id: string, enabled: boolean): void }) {
  const rate = successRate(flow)
  const chip = triggerChip(flow.trigger)
  const subflow = flow.kind === "subflow"
  // A Subflow has no switch, so it is never shown as off.
  const cell = flow.enabled || subflow ? CELL : `${CELL} opacity-40`

  return (
    // A click anywhere on the row picks it; the name is the button the keyboard reaches.
    <tr
      data-flow={flow.id}
      data-off={flow.enabled || subflow ? undefined : "true"}
      onClick={() => onPick(flow.id)}
      className={picked
        ? "cursor-pointer border-b border-base-300 bg-primary/10 shadow-[inset_3px_0_0_var(--color-primary)]"
        : "cursor-pointer border-b border-base-300 hover:bg-base-200"}
    >
      <td className={CELL} onClick={e => e.stopPropagation()}>
        {/* A subflow Node runs a Subflow, never a trigger, so it has nothing to switch. */}
        {subflow
          ? <span className="inline-flex min-h-11 items-center pl-2" title="Subflow: runs only from a subflow Node"><SubflowMark className="size-5" /></span>
          : flow.pausedBy && !flow.enabled
            ? <PausedSwitch flow={flow} runIds={flow.pausedBy.runIds} onSwitch={onSwitch} />
            : (
              <label className="inline-flex min-h-11 cursor-pointer items-center pl-1" title={flow.enabled ? "On: its trigger starts Runs" : "Off: its trigger starts no Runs"}>
                <input type="checkbox" role="switch" className={SWITCH} checked={flow.enabled} onChange={e => onSwitch(flow.id, e.target.checked)} aria-label={`${flow.name} on`} />
              </label>
            )}
      </td>
      <td className={cell}>
        <button type="button" className="cursor-pointer rounded-sm text-left font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" aria-pressed={picked}>{flow.name}</button>
        {subflow ? <SubflowLine version={flow.version} summary={summary} /> : <span className="block text-[13px] text-base-content/60">v{flow.version} · <span data-trigger={chip.kind} className={TRIGGER_CHIP[chip.kind]} title={chip.title}>{chip.text}</span></span>}
      </td>
      <td className={`${cell} ${WIDE_ONLY}`}><Sparkline bars={bars} days={days} on={flow.enabled || subflow} /></td>
      <td className={`${cell} text-right`}>{flow.runs.toLocaleString("en-US")}</td>
      <td className={`${cell} text-right whitespace-nowrap`}>
        <span className="flex items-center justify-end gap-2">
          {percent(rate)}
          <span className="block h-1.5 w-[46px] overflow-hidden rounded-full bg-base-300" aria-hidden>
            {rate !== null && <span data-rating={ratingOf(rate)} className={RATE_FILL[ratingOf(rate)]} style={{ width: `${rate * 100}%` }} />}
          </span>
        </span>
      </td>
      <td className={`${cell} ${WIDE_ONLY} text-right whitespace-nowrap`}>{shortTime(flow.timeSec.median)}</td>
      <td className={`${cell} text-right whitespace-nowrap`}>{dollars(flow.runs ? flow.costUsd.avg : null)}</td>
    </tr>
  )
}

const CHIP = "rounded bg-base-300 px-1.5 font-mono text-xs"

// A Subflow's version, what it takes and gives back, and the Flows that run it.
function SubflowLine({ version, summary }: { version: number; summary?: FlowSummary }) {
  const inputs = summary?.inputs ?? []
  const outputs = summary?.outputs ?? []
  const usedBy = summary?.usedBy ?? []

  return (
    <span className="flex flex-wrap items-center gap-1 text-[13px] text-base-content/60">
      v{version} ·
      {inputs.map(i => <span key={i.key} className={CHIP} title={i.type}>{i.key}</span>)}
      <span aria-label="gives">→</span>
      {outputs.map(o => <span key={o.key} className={CHIP}>{o.key}:{o.type}</span>)}
      {usedBy.length > 0 && <> · used by {usedBy.map(id => (
        <a key={id} data-used-by className="text-primary hover:underline" href={formatRoute({ page: "editor", flowId: id })} onClick={e => e.stopPropagation()}>{id}</a>
      ))}</>}
    </span>
  )
}

// A dropdown rather than a title, so the failed Runs it lists can be followed; it opens on hover and on focus.
function PausedSwitch({ flow, runIds, onSwitch }: { flow: FlowStats; runIds: string[]; onSwitch(id: string, enabled: boolean): void }) {
  return (
    <div className="dropdown dropdown-hover dropdown-right" data-paused>
      <label className="inline-flex min-h-11 cursor-pointer items-center pl-1">
        <input type="checkbox" role="switch" className={PAUSED_SWITCH} checked={false} onChange={e => onSwitch(flow.id, e.target.checked)} aria-label={`${flow.name} on`} />
      </label>
      <div tabIndex={0} role="tooltip" className="dropdown-content z-10 w-60 rounded-box border border-base-300 bg-base-100 p-3 text-[13px] shadow-md">
        <p className="font-semibold">Paused: {runIds.length} failed Runs in a row</p>
        <p className="text-base-content/60">Switch it on to start counting again.</p>
        <ul className="mt-1">
          {runIds.map(id => <li key={id}><a className="link link-primary font-mono" href={formatRoute({ page: "runs", runId: id })}>{id}</a></li>)}
        </ul>
      </div>
    </div>
  )
}

const SPARK_HEIGHT = 24

function Sparkline({ bars, days, on }: { bars: number[]; days: number; on: boolean }) {
  // The page works its bars out afresh on every render, so they are compared by what they hold.
  const key = bars.join()
  const options = useMemo(() => sparkOptions(key ? key.split(",").map(Number) : [], on, SPARK_HEIGHT), [key, on])

  return <Chart options={options} height={SPARK_HEIGHT} className="w-20" label={`${bars.reduce((a, b) => a + b, 0)} Runs in ${days} days`} />
}
