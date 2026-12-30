import type { ApexOptions } from "apexcharts"
import type { DayStats, FlowStats } from "./api.ts"
import { tip, type Figure } from "./chartTip.ts"
import { formatDuration } from "./duration.ts"
import { dayLabel, delta, dollars, markersOf, percent, shortTime, type Delta, type Marker, type VersionStats } from "./flowStats.ts"
import { formatCost, outcomeColor, type RunPoint } from "./runHistory.ts"
import { shortId } from "./runList.ts"

const FAINT = "color-mix(in oklab, var(--color-base-content) 10%, transparent)"
const MUTED = "color-mix(in oklab, var(--color-base-content) 60%, transparent)"
export const OTHER = "color-mix(in oklab, var(--color-base-content) 40%, transparent)"

// Every row of a bar list, and the names beside it, so the two line up.
export const ROW = 28

// Only a chart with points worth stopping at takes the keyboard; the rest have their names and figures beside them.
const plain = (type: "bar" | "line", height: number, keyboard = false): ApexOptions["chart"] => ({
  accessibility: { keyboard: { enabled: keyboard } },
  type, height, width: "100%", background: "transparent", fontFamily: "inherit", foreColor: MUTED,
  toolbar: { show: false }, zoom: { enabled: false }, selection: { enabled: false },
  // The stats refresh while the page is open, and a chart that grew again each time would distract.
  animations: { enabled: false },
})

// The legends and chips beside a bar show its colour in full, so the bar does too.
const SOLID = { opacity: 1 }

const tooltip = (html: (index: number, series: number) => string): ApexOptions["tooltip"] => ({
  custom: ({ dataPointIndex, seriesIndex }: { dataPointIndex: number; seriesIndex: number }) => (dataPointIndex < 0 ? "" : html(dataPointIndex, seriesIndex)),
})

// The first round number at or over the largest value whose half is round too, for ticks at none, half and all of it.
export function roundMax(values: (number | null)[], least: number): number {
  const most = Math.max(least, ...values.map(v => v ?? 0))
  const unit = 10 ** Math.floor(Math.log10(most))

  return [1, 2, 4, 6, 8, 10].map(n => n * unit).find(n => n >= most) ?? most
}

export const SUCCEEDED = "var(--color-success)"
export const UNSUCCESSFUL = "var(--color-error)"
export const COST = "var(--color-primary)"

const finished = (d: DayStats) => d.finished ?? (d.successRate === null ? 0 : d.runs)
const succeeded = (d: DayStats) => Math.round((d.successRate ?? 0) * finished(d))

const ENDED = [
  { name: "Succeeded", color: SUCCEEDED, value: succeeded },
  { name: "Didn't succeed", color: UNSUCCESSFUL, value: (d: DayStats) => finished(d) - succeeded(d) },
  { name: "Not finished", color: OTHER, value: (d: DayStats) => d.runs - finished(d) },
]

// The versions that went live on one day, such as v20–22.
const versionsLabel = (versions: number[]) => (versions.length > 1 ? `v${versions[0]}–${versions.at(-1)}` : `v${versions[0]}`)

const runsText = (runs: number) => `${runs} ${runs === 1 ? "Run" : "Runs"}`

const change = (d?: Delta) => (d ? ` <span class="${d.better ? "text-success" : "text-error"}">${d.up ? "▲" : "▼"}${d.text}</span>` : "")

const HEADING = "text-[11px] font-semibold text-base-content/60"

// A day in sections: how its Runs ended, what they cost, and how each version that went live compares with the one before.
function dayTip(d: DayStats, went: Marker[]): string {
  const rows = went.map(({ version: v, before }) => `<tr>
    <th class="py-1 text-left font-semibold">v${v.version}</th>
    <td class="py-1 pl-5 text-right">${percent(v.successRate)}${change(before && delta(v.successRate, before.successRate, false))}</td>
    <td class="py-1 pl-5 text-right">${dollars(v.avgCostUsd)}${change(before && delta(v.avgCostUsd, before.avgCostUsd, true))}</td>
    <td class="py-1 pl-5 text-right">${shortTime(v.medianSec)}${change(before && delta(v.medianSec, before.medianSec, true))}</td>
  </tr>`).join("")

  return tip({
    title: dayLabel(d.day),
    aside: runsText(d.runs),
    figures: [
      ENDED.filter(e => e.value(d) > 0).map(e => ({ name: e.name, value: String(e.value(d)), color: e.color })),
      finished(d) ? [{ name: "Success rate", value: percent(d.successRate) }, { name: "Average cost", value: dollars(d.avgCostUsd), color: COST }] : [],
    ],
    extra: rows && `<table class="w-full tabular-nums">
        <thead><tr class="${HEADING}"><th class="pb-1 text-left">Went live</th><th class="pb-1 pl-5 text-right">Success</th><th class="pb-1 pl-5 text-right">Avg cost</th><th class="pb-1 pl-5 text-right">Median</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="mt-1.5 text-[11px] text-base-content/60">▲▼ against the version before</div>`,
  })
}

// Runs by day, stacked by how they ended, with what one cost as a line on the scale to the right and a labelled line where a version went live.
export function trendOptions(daily: DayStats[], versions: VersionStats[], height: number): ApexOptions {
  const markers = markersOf(daily, versions)
  const live = [...new Set(markers.map(m => m.index))].map(index => ({ day: daily[index]!.day, label: versionsLabel(markers.filter(m => m.index === index).map(m => m.version.version)) }))
  const every = Math.max(1, Math.ceil(daily.length / 8))
  const labels = { minWidth: 32, style: { fontSize: "11px" } }
  const axis = { min: 0, tickAmount: 2, axisBorder: { show: false }, axisTicks: { show: false } }

  return {
    chart: { ...plain("line", height, true), stacked: true, stackOnlyBar: true },
    series: [
      ...ENDED.map(s => ({ name: s.name, type: "bar", data: daily.map(s.value) })),
      { name: "Average cost", type: "line", data: daily.map(d => d.avgCostUsd) },
    ],
    colors: [...ENDED.map(s => s.color), COST],
    fill: SOLID,
    stroke: { width: [0, 0, 0, 2], curve: "straight", lineCap: "round" },
    // A dot on each day's cost, so one between days with no Runs still shows.
    markers: { size: [0, 0, 0, 3], strokeWidth: 0, hover: { sizeOffset: 1 } },
    plotOptions: { bar: { columnWidth: "70%", borderRadius: 2, borderRadiusApplication: "end", borderRadiusWhenStacked: "last" } },
    dataLabels: { enabled: false },
    legend: { show: false },
    // The room above holds the versions' labels.
    grid: { borderColor: FAINT, strokeDashArray: 0, padding: { top: live.length ? 22 : -10, bottom: 0, left: 4, right: 4 } },
    xaxis: {
      type: "category",
      categories: daily.map(d => d.day),
      tickPlacement: "between",
      labels: {
        rotate: 0, hideOverlappingLabels: false, style: { fontSize: "11px" },
        formatter: (day: string) => ((daily.length - 1 - daily.findIndex(d => d.day === day)) % every === 0 ? dayLabel(day) : ""),
      },
      axisBorder: { show: true, color: FAINT },
      axisTicks: { show: false },
      crosshairs: { show: false },
      tooltip: { enabled: false },
    },
    yaxis: [
      { ...axis, seriesName: ENDED.map(s => s.name), max: roundMax(daily.map(d => d.runs), 2), labels: { ...labels, formatter: v => String(Math.round(v)) } },
      { ...axis, seriesName: "Average cost", opposite: true, max: roundMax(daily.map(d => d.avgCostUsd), 0.02), labels: { ...labels, formatter: v => dollars(v) } },
    ],
    annotations: {
      xaxis: live.map(({ day, label }) => ({
        x: day, borderColor: OTHER, strokeDashArray: 3, borderWidth: 1,
        label: {
          text: label, orientation: "vertical", position: "top", textAnchor: "middle", offsetX: 3,
          // ApexCharts hangs it from the plot's top; lifted by its own length, about 6px a letter, it stands on it.
          offsetY: -16 - label.length * 6, borderWidth: 0,
          style: { background: "transparent", color: MUTED, fontSize: "10px", padding: { left: 0, right: 0, top: 0, bottom: 0 } },
        },
      })),
    },
    tooltip: {
      ...tooltip(i => dayTip(daily[i]!, markers.filter(m => m.index === i))),
      shared: true, intersect: false,
    },
  }
}

export type Ending = { status: string; color: string; runs: number }

// How the Runs ended, as shares of one bar.
export function endingsOptions(ends: Ending[], height: number): ApexOptions {
  const all = ends.reduce((sum, e) => sum + e.runs, 0)

  return {
    chart: { ...plain("bar", height), stacked: true, stackType: "100%", sparkline: { enabled: true } },
    series: ends.map(e => ({ name: e.status, data: [e.runs] })),
    colors: ends.map(e => e.color),
    fill: SOLID,
    plotOptions: { bar: { horizontal: true, barHeight: "100%", borderRadius: 4, borderRadiusApplication: "around", borderRadiusWhenStacked: "all" } },
    // The gap between one share and the next.
    stroke: { width: 2, colors: ["var(--color-base-200)"] },
    dataLabels: {
      enabled: true,
      style: { fontSize: "12px", fontWeight: 600, colors: ["#111113"] },
      // A share too thin for its label is left to the list below.
      formatter: (_, at) => {
        const share = (ends[at?.seriesIndex ?? -1]?.runs ?? 0) / all

        return share >= 0.08 ? percent(share) : ""
      },
    },
    legend: { show: false },
    xaxis: { categories: [""] },
    tooltip: { ...tooltip((_, s) => tip({
      title: ends[s]!.status, color: ends[s]!.color,
      figures: [[{ name: "Runs", value: `${ends[s]!.runs} of ${all}` }, { name: "Share", value: percent(ends[s]!.runs / all) }]],
    })), shared: false, intersect: true },
  }
}

export type BarRow = { name: string; value: number; color: string; figures: Figure[]; hint?: string }

// Bars of one list on one scale, with no axis: the names and figures sit either side, in rows as tall.
export function barsOptions(rows: BarRow[], onPick?: (index: number) => void): ApexOptions {
  return {
    chart: {
      ...plain("bar", rows.length * ROW),
      sparkline: { enabled: true },
      events: onPick && { dataPointSelection: (_: unknown, __: unknown, at?: { dataPointIndex: number }) => { if (at && at.dataPointIndex >= 0) onPick(at.dataPointIndex) } },
    },
    series: [{ name: "", data: rows.map(r => r.value) }],
    colors: rows.map(r => r.color),
    fill: SOLID,
    plotOptions: { bar: { horizontal: true, distributed: true, barHeight: "42%", borderRadius: 4, borderRadiusApplication: "end" } },
    dataLabels: { enabled: false },
    legend: { show: false },
    xaxis: { categories: rows.map(r => r.name), min: 0, max: Math.max(...rows.map(r => r.value)) },
    tooltip: { ...tooltip(i => tip({ title: rows[i]!.name, color: rows[i]!.color, figures: [rows[i]!.figures], hint: rows[i]!.hint })), shared: false, intersect: false },
  }
}

// How much of its budget the median Run uses, with a mark at the most any used.
export function headroomOptions({ medianUsedPct, maxUsedPct, runsWithBudget, hit }: NonNullable<FlowStats["budget"]>, height: number): ApexOptions {
  const color = medianUsedPct >= 80 ? "var(--color-warning)" : "var(--color-success)"

  return {
    chart: { ...plain("bar", height), sparkline: { enabled: true } },
    series: [{ name: "Used", data: [{ x: "Budget", y: medianUsedPct, goals: [{ name: "Most used", value: maxUsedPct, strokeWidth: 3, strokeHeight: 16, strokeColor: "var(--color-base-content)" }] }] }],
    colors: [color],
    fill: SOLID,
    plotOptions: { bar: { horizontal: true, barHeight: "70%", borderRadius: 4, borderRadiusApplication: "end", colors: { backgroundBarColors: ["var(--color-base-300)"], backgroundBarRadius: 4 } } },
    dataLabels: { enabled: false },
    legend: { show: false },
    // A Run can end a little over its budget, and its mark must still fit.
    xaxis: { min: 0, max: Math.max(100, maxUsedPct + 2) },
    tooltip: { ...tooltip(() => tip({
      title: "Budget used", aside: runsText(runsWithBudget),
      figures: [[{ name: "Median Run", value: `${medianUsedPct}%`, color }, { name: "The most", value: `${maxUsedPct}%`, color: "var(--color-base-content)" }, { name: "Hit budget", value: String(hit) }]],
    })), shared: false, intersect: false },
  }
}

// Runs per day in a table row, against the Flow's own busiest day; an empty day keeps a hairline, so gaps read as days.
export function sparkOptions(bars: number[], on: boolean, height: number): ApexOptions {
  const most = Math.max(1, ...bars)
  const color = on ? "var(--color-secondary)" : MUTED

  return {
    chart: { ...plain("bar", height), sparkline: { enabled: true } },
    series: [{ name: "Runs", data: bars.map((runs, i) => ({ x: String(i), y: Math.max(runs, most * (runs ? 0.08 : 0.04)), fillColor: runs ? color : "var(--color-base-300)" })) }],
    fill: SOLID,
    plotOptions: { bar: { columnWidth: "75%", borderRadius: 1, borderRadiusApplication: "end" } },
    dataLabels: { enabled: false },
    legend: { show: false },
    yaxis: { min: 0, max: most },
    states: { hover: { filter: { type: "none" } } },
    tooltip: { enabled: false },
  }
}

export type HistoryKind = "cost" | "duration"

const HISTORY = {
  cost: { name: "Cost", value: (p: RunPoint) => p.costUsd },
  duration: { name: "Duration", value: (p: RunPoint) => p.durationMs },
} as const

// One figure across a Flow's finished Runs, oldest first, each point in the colour of how its Run ended.
export function historyOptions(kind: HistoryKind, points: RunPoint[], height: number, onPick: (runId: string) => void): ApexOptions {
  const { name, value } = HISTORY[kind]
  const values = points.map(value)

  return {
    chart: {
      ...plain("line", height, true),
      events: { markerClick: (_, __, at) => { const p = points[at?.dataPointIndex ?? -1]; if (p) onPick(p.id) } },
    },
    series: [{ name, data: values }],
    colors: [OTHER],
    stroke: { width: 1, curve: "straight" },
    markers: {
      size: 4, strokeWidth: 1, strokeColors: "var(--color-base-200)", hover: { size: 6 },
      discrete: points.map((p, i) => ({ seriesIndex: 0, dataPointIndex: i, size: 4, fillColor: outcomeColor(p.status), strokeColor: "var(--color-base-200)" })),
    },
    dataLabels: { enabled: false },
    legend: { show: false },
    grid: { borderColor: FAINT, padding: { top: -14, bottom: -6, left: 8, right: 8 }, yaxis: { lines: { show: false } } },
    xaxis: {
      type: "category", categories: points.map(p => p.id),
      labels: { show: false }, axisTicks: { show: false }, axisBorder: { show: true, color: FAINT }, tooltip: { enabled: false },
      crosshairs: { show: true, stroke: { color: MUTED, width: 1, dashArray: 0 } },
    },
    yaxis: { show: false, min: 0, max: Math.max(...values) || 1 },
    tooltip: tooltip(i => {
      const p = points[i]!

      return tip({
        title: `Run ${shortId(p.id)}`, note: p.subject,
        figures: [[{ name: "Ended", value: p.status, color: outcomeColor(p.status) }, { name: "Cost", value: formatCost(p.costUsd) }, { name: "Duration", value: formatDuration(p.durationMs) }]],
        hint: "Click to open it",
      })
    }),
  }
}
