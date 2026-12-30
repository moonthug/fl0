import type { DayStats, FlowStats } from "./api.ts"
import { DEFAULT_SORT, type FlowsView, type SortKey } from "./route.ts"

export type VersionStats = FlowStats["versions"][number]

// Fewer Runs than this say too little about a version to compare it with another.
export const ENOUGH_RUNS = 5

// The share of finished Runs that succeeded; null until one finishes, as the server counts a version's.
export function successRate({ byStatus: s }: Pick<FlowStats, "byStatus">): number | null {
  const finished = s.succeeded + s.failed + s.stuck + s.stopped

  return finished ? s.succeeded / finished : null
}

export type Rating = "good" | "fair" | "poor"

export function ratingOf(rate: number): Rating {
  return rate >= 0.85 ? "good" : rate >= 0.5 ? "fair" : "poor"
}

// The share of the money that went on Runs that didn't succeed.
export const wastedShare = ({ costUsd }: Pick<FlowStats, "costUsd">) => (costUsd.total ? costUsd.wasted / costUsd.total : 0)

export const percent = (share: number | null) => (share === null ? "—" : `${Math.round(share * 100)}%`)

export function dollars(usd: number | null): string {
  if (usd === null) return "—"
  if (usd === 0) return "$0"
  if (usd < 0.01) return "<$0.01"

  return usd >= 100 ? `$${Math.round(usd).toLocaleString("en-US")}` : `$${usd.toFixed(2)}`
}

// One unit where one is enough: 12s, 15.7m, 1h 29m.
export function shortTime(sec: number | null): string {
  if (sec === null) return "—"
  if (Math.round(sec) < 60) return `${Math.round(sec)}s`
  // Below this, one decimal still reads under 60.
  if (sec < 59.95 * 60) return `${(sec / 60).toFixed(1)}m`
  const minutes = Math.round(sec / 60)

  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export type Delta = { up: boolean; better: boolean; text: string }

// How far now is from before, as a percentage, or as ×N once it has doubled; nothing for a change too small to mean much.
export function delta(now: number | null, before: number | null, lowerIsBetter: boolean): Delta | undefined {
  if (now === null || !before) return undefined
  const change = Math.round(((now - before) / before) * 100)
  if (Math.abs(change) < 5) return undefined
  const times = now / before
  const text = change >= 100 ? `${times >= 10 ? Math.round(times) : times.toFixed(1)}×` : `${Math.abs(change)}%`

  return { up: change > 0, better: lowerIsBetter === change < 0, text }
}

// The version a version is measured against: the last one before it with enough Runs, if it has enough itself.
export function comparedWith(versions: VersionStats[], i: number): VersionStats | undefined {
  if (versions[i]!.runs < ENOUGH_RUNS) return undefined

  return versions.slice(i + 1).find(v => v.runs >= ENOUGH_RUNS)
}

// The version that succeeds most often, the cheaper on a tie; none when there is nothing to be better than.
export function bestVersion(versions: VersionStats[]): number | undefined {
  if (versions.length < 2) return undefined
  const [best] = versions
    .filter(v => v.runs >= ENOUGH_RUNS && v.successRate)
    .toSorted((a, b) => b.successRate! - a.successRate! || a.avgCostUsd - b.avgCostUsd)

  return best?.version
}

export type TriggerKind = "cron" | "adapter" | "manual"
export type TriggerChip = { kind: TriggerKind; text: string; title: string }

// The trigger in a few words, from the line fl0 flows prints; a shape it doesn't know shows as it is.
export function triggerChip({ kind, detail }: FlowStats["trigger"]): TriggerChip {
  if (kind === "cron") {
    const cron = detail.replace(/^cron /, "")

    return { kind, text: cronText(cron), title: cron }
  }
  if (kind === "adapter") {
    const [, adapter, event] = /^adapter (\S+) (\S+)/.exec(detail) ?? []

    return { kind, text: adapter ? `${adapter} · ${event}` : detail, title: detail.replace(/^adapter /, "") }
  }

  return { kind: "manual", text: kind === "manual" ? "Start Run" : detail, title: kind === "manual" ? "Started by hand" : detail }
}

// The schedules people write most, in words; any other stays a cron expression.
export function cronText(cron: string): string {
  const everyMinutes = /^\*\/(\d+) \* \* \* \*$/.exec(cron)
  if (everyMinutes) return `every ${everyMinutes[1]} min`
  if (/^\d+ \* \* \* \*$/.test(cron)) return "hourly"
  const at = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5)$/.exec(cron)
  if (at) return `${at[3] === "*" ? "daily" : "weekdays"} at ${at[2]!.padStart(2, "0")}:${at[1]!.padStart(2, "0")}`

  return cron
}

const BARS = 30

// Each Flow's Runs per day on one time axis, so the sparklines line up, with days added together when there are too many to draw.
export function activity(list: Pick<FlowStats, "id" | "perDay">[]): { days: number; bars: Map<string, number[]> } {
  const days = Math.max(7, ...list.map(f => f.perDay.length))
  const each = Math.ceil(days / BARS)
  const count = Math.ceil(days / each)

  const bars = new Map(list.map(f => {
    const sums = Array.from({ length: count }, () => 0)
    // Counted back from today, so the last bar is always the newest days.
    f.perDay.toReversed().forEach((runs, i) => { sums[count - 1 - Math.floor(i / each)]! += runs })

    return [f.id, sums] as const
  }))

  return { days, bars }
}

const SORT_VALUE: Record<Exclude<SortKey, "name">, (f: FlowStats) => number | null> = {
  runs: f => f.runs,
  success: successRate,
  time: f => f.timeSec.median,
  cost: f => (f.runs ? f.costUsd.avg : null),
}

export const matches = (f: { id: string; name: string }, q = "") => `${f.name} ${f.id}`.toLowerCase().includes(q.trim().toLowerCase())

// The Flows the search finds, sorted: names from A, figures from the largest, and a Flow without the figure always last.
export function listFlows(list: FlowStats[], { q = "", sort = DEFAULT_SORT, reverse = false }: FlowsView): FlowStats[] {
  const found = list.filter(f => matches(f, q))
  const turn = reverse ? -1 : 1
  const byName = (a: FlowStats, b: FlowStats) => a.name.localeCompare(b.name)
  if (sort === "name") return found.toSorted((a, b) => turn * byName(a, b))
  const value = SORT_VALUE[sort]

  return found.toSorted((a, b) => {
    const [x, y] = [value(a), value(b)]
    if (x === null || y === null) return Number(x === null) - Number(y === null) || byName(a, b)

    return turn * (y - x) || byName(a, b)
  })
}

export type Marker = { index: number; version: VersionStats; before?: VersionStats }

// Where each version went live on the chart's days, by UTC day; one live before the first day has no marker.
export function markersOf(days: Pick<DayStats, "day">[], versions: VersionStats[]): Marker[] {
  const index = new Map(days.map((d, i) => [d.day, i]))
  const oldestFirst = versions.toSorted((a, b) => a.version - b.version)

  return oldestFirst.flatMap((version, i) => {
    const at = index.get(version.liveAt.slice(0, 10))

    return at === undefined ? [] : [{ index: at, version, before: oldestFirst[i - 1] }]
  })
}

export const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })

// What changed from the version before, in the words the versions table uses.
export function describeMarker({ version, before }: Marker): string {
  const went = `v${version.version} went live ${dayLabel(version.liveAt.slice(0, 10))}`
  if (!before) return went
  const changes = [
    ["success", delta(version.successRate, before.successRate, false)],
    ["cost", delta(version.avgCostUsd, before.avgCostUsd, true)],
    ["median", delta(version.medianSec, before.medianSec, true)],
  ] as const
  const said = changes.flatMap(([name, d]) => (d ? [`${name} ${d.up ? "▲" : "▼"}${d.text}`] : []))

  return `${went}; against v${before.version}: ${said.length ? said.join(", ") : "about the same"}`
}

export type Trend = { up: boolean; better: boolean }

// Which way the last 7 days went from the 7 before; nothing without both, or with no change.
export function trendOf(last: number | null, prior: number | null, betterWhen: "higher" | "lower"): Trend | undefined {
  if (last === null || prior === null || last === prior) return undefined
  const up = last > prior

  return { up, better: up === (betterWhen === "higher") }
}

type Tokens = NonNullable<FlowStats["tokens"]>

export function formatTokens(count: number | null | undefined): string {
  if (count === null || count === undefined) return "—"
  if (count >= 1e6) return `${(count / 1e6).toFixed(1)}M`
  if (count >= 1e3) return `${(count / 1e3).toFixed(1)}k`

  return String(Math.round(count))
}

// Per Run that recorded tokens; an older Run without them doesn't count as zero.
export const perRun = (tokens: Tokens | undefined, key: "input" | "output") => (tokens?.runs ? tokens[key] / tokens.runs : null)

// Cache read ÷ all input; the SDK's input leaves out cache reads and writes, and both are input.
export function cacheRate(tokens: Tokens | undefined): string {
  const all = tokens ? tokens.input + tokens.cacheRead + tokens.cacheWrite : 0

  return percent(tokens && all ? tokens.cacheRead / all : null)
}
