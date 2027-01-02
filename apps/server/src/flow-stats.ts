import type { FlowVersions, RunNodeRow, RunStatsRow, SqliteEventLog, Tokens } from "@fl0/db"
import type { Flow } from "@fl0/graph"
import { Cron } from "croner"
import { pausedByFailures, type FlowSwitch, type FlowSwitchRead } from "./flow-switch.ts"
import { describeTrigger, type FlowEntry, type FlowFolder } from "./flows.ts"
import { reviewersOf, type ReviewLog, type ReviewerAgreement } from "./reviewer-agreement.ts"

const DAY = 24 * 60 * 60 * 1000
const STATUSES = ["succeeded", "failed", "stuck", "stopped", "running", "waiting"] as const
type Status = (typeof STATUSES)[number]

export type StatsDays = 7 | 30 | "all"

export type FlowStats = {
  id: string
  name: string
  version: number
  enabled: boolean
  // Set while fl0 has the Flow off after failed Runs in a row, with who it says switched it and those Runs (ADR 0034).
  pausedBy?: { by: string; runIds: string[] }
  kind: "flow" | "subflow"
  trigger: { kind: string; detail: string }
  runs: number
  byStatus: Record<Status, number>
  timeSec: { median: number | null; p90: number | null }
  costUsd: { total: number; avg: number; perSuccess: number | null; wasted: number }
  // Summed over the Runs that recorded tokens; runs counts those, for averages per Run.
  tokens?: Tokens & { runs: number }
  // Per UTC day, the same days as perDay; null where no Run of the day says.
  daily: DayStats[]
  // The last 7 UTC days and the 7 before, whatever the period.
  weekOnWeek: { last: WeekStats; prior: WeekStats }
  // spent ÷ budget over Runs that had one; hit counts those that spent it.
  budget?: { runsWithBudget: number; hit: number; maxUsedPct: number; medianUsedPct: number }
  // Runs per UTC day, oldest first, not the viewer's local day.
  perDay: number[]
  lastRunAt: string | null
  nextRunAt?: string
  // liveAt is the version's first Run's start.
  versions: { version: number; runs: number; successRate: number | null; medianSec: number | null; avgCostUsd: number; liveAt: string }[]
  nodes: { id: string; type: string; costUsd: number; timeSec: number; failures: number }[]
  endings: { reason: string; runs: number }[]
  reworkRuns: number
  // Each reviewer agent's verdicts against the person's first review of the PR; left out when no agent gave one.
  reviewers?: ReviewerAgreement[]
}

export type DayStats = {
  day: string
  runs: number
  finished: number
  avgCostUsd: number | null
  successRate: number | null
  tokensIn: number | null
  tokensOut: number | null
  cacheRate: number | null
}

export type WeekStats = { runs: number; successRate: number | null; costPerRunUsd: number | null; medianSec: number | null }

const startOfDay = (ms: number) => Math.floor(ms / DAY) * DAY

// The start of the period's first UTC day; none for all.
export const startOfPeriod = (days: number, now: Date) => startOfDay(now.getTime()) - (days - 1) * DAY

const sinceOf = (days: number | "all", now: Date) => (days === "all" ? undefined : new Date(startOfPeriod(days, now)).toISOString())

// ?days= as the route takes it: 7, 30 or all, 30 when left out.
export function parseDays(asked: string | undefined, now: Date): { stats: StatsDays; since?: string } | undefined {
  if (asked === "all") return { stats: "all" }
  const days = asked === undefined ? 30 : asked === "7" ? 7 : asked === "30" ? 30 : undefined
  if (!days) return undefined

  return { stats: days, since: sinceOf(days, now) }
}

// Nearest rank, as the scorecard takes it: a value a real Run had.
function percentile(sorted: number[], p: number): number | null {
  return sorted.length ? sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]! : null
}

// Map.groupBy, which the server's lib doesn't have yet.
function groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>()
  for (const item of items) {
    const k = key(item)
    const group = groups.get(k)
    if (group) group.push(item)
    else groups.set(k, [item])
  }
  return groups
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

// A Run's time, less what it spent waiting on a person; only for a finished Run.
const timeSecOf = (run: RunStatsRow) => (Date.parse(run.finishedAt!) - Date.parse(run.startedAt) - run.waitingMs) / 1000

// A reason is free text (an executor's error, a sub-Flow's reason, an end node's template), so only shapes the engine writes pass, with node and edge ids the Flow has; the rest reads "other", so no login or email leaves the server.
export function endingOf(reason: string, ids: ReadonlySet<string> = new Set()): string {
  if (/\brun budget of \$[\d.,]+ (spent|ran out)/.test(reason)) return "budget spent"
  if (/\bstopped by\b/.test(reason)) return "stopped by a person"
  if (/^no workspace: /.test(reason)) return "no workspace"
  const limit = /(?:^|; )([\w-]+) reached its limit of \d+/.exec(reason)
  if (limit && ids.has(limit[1]!)) return `${limit[1]} reached its limit`
  const unmatched = /^no edge out of ([\w-]+) matched$/.exec(reason)
  if (unmatched && ids.has(unmatched[1]!)) return reason
  const node = /^([\w-]+)(: | ended failed$)/.exec(reason)
  if (node && ids.has(node[1]!)) return `${node[1]} failed`

  return "other"
}

type TriggerNode = Extract<Flow["nodes"][number], { type: "trigger" }>

function nextRunOf(trigger: TriggerNode | undefined, now: Date): string | undefined {
  if (trigger?.source !== "cron" || !trigger.cron) return undefined
  try {
    return new Cron(trigger.cron, { paused: true }).nextRun(now)?.toISOString()
  } catch {
    return undefined
  }
}

// The period's Runs by UTC day, oldest first.
function byDay(runs: RunStatsRow[], days: StatsDays, now: Date): { day: number; runs: RunStatsRow[] }[] {
  const today = startOfDay(now.getTime())
  const first = days === "all" ? (runs.length ? startOfDay(runs.reduce((min, r) => Math.min(min, Date.parse(r.startedAt)), Infinity)) : today + DAY) : today - (days - 1) * DAY
  const buckets = Array.from({ length: Math.max(0, Math.round((today - first) / DAY) + 1) }, (_, i) => ({ day: first + i * DAY, runs: [] as RunStatsRow[] }))
  for (const run of runs) {
    const i = Math.round((startOfDay(Date.parse(run.startedAt)) - first) / DAY)
    if (i >= 0 && i < buckets.length) buckets[i]!.runs.push(run)
  }

  return buckets
}

function tokensOf(runs: RunStatsRow[]): (Tokens & { runs: number }) | undefined {
  const recorded = runs.flatMap(r => (r.tokens ? [r.tokens] : []))
  if (!recorded.length) return undefined

  return { input: sum(recorded.map(t => t.input)), output: sum(recorded.map(t => t.output)), cacheRead: sum(recorded.map(t => t.cacheRead)), cacheWrite: sum(recorded.map(t => t.cacheWrite)), runs: recorded.length }
}

const finishedOf = (runs: RunStatsRow[]) => runs.filter(r => r.finishedAt)
const rateOf = (runs: RunStatsRow[]) => {
  const finished = finishedOf(runs)
  return finished.length ? finished.filter(r => r.status === "succeeded").length / finished.length : null
}

function dayStats(day: number, runs: RunStatsRow[]): DayStats {
  const tokens = tokensOf(runs)
  // Cache reads and writes are input too; the SDK's input counts neither.
  const allIn = tokens ? tokens.input + tokens.cacheRead + tokens.cacheWrite : 0

  return {
    day: new Date(day).toISOString().slice(0, 10),
    runs: runs.length,
    finished: finishedOf(runs).length,
    avgCostUsd: finishedOf(runs).length ? sum(finishedOf(runs).map(r => r.costUsd)) / finishedOf(runs).length : null,
    successRate: rateOf(runs),
    tokensIn: tokens ? tokens.input / tokens.runs : null,
    tokensOut: tokens ? tokens.output / tokens.runs : null,
    cacheRate: tokens && allIn ? tokens.cacheRead / allIn : null,
  }
}

function weekStats(runs: RunStatsRow[]): WeekStats {
  return {
    runs: runs.length,
    successRate: rateOf(runs),
    costPerRunUsd: runs.length ? sum(runs.map(r => r.costUsd)) / runs.length : null,
    medianSec: percentile(sortedTimes(runs), 0.5),
  }
}

function weekOnWeekOf(runs: RunStatsRow[], now: Date): FlowStats["weekOnWeek"] {
  const lastStart = startOfDay(now.getTime()) - 6 * DAY
  const priorStart = lastStart - 7 * DAY
  const at = (r: RunStatsRow) => Date.parse(r.startedAt)

  return { last: weekStats(runs.filter(r => at(r) >= lastStart)), prior: weekStats(runs.filter(r => at(r) >= priorStart && at(r) < lastStart)) }
}

function budgetOf(runs: RunStatsRow[], ids: ReadonlySet<string>): FlowStats["budget"] {
  const budgeted = runs.filter(r => r.budgetUsd)
  if (!budgeted.length) return undefined
  const used = budgeted.map(r => ((r.spentUsd ?? r.costUsd) / r.budgetUsd!) * 100).toSorted((a, b) => a - b)
  const hit = budgeted.filter(r => (r.spentUsd ?? r.costUsd) >= r.budgetUsd! || (r.reason && endingOf(r.reason, ids) === "budget spent")).length

  return { runsWithBudget: budgeted.length, hit, maxUsedPct: Math.round(used.at(-1)!), medianUsedPct: Math.round(percentile(used, 0.5)!) }
}

const sortedTimes = (runs: RunStatsRow[]) => runs.filter(r => r.finishedAt).map(timeSecOf).toSorted((a, b) => a - b)

// One entry per valid Flow in the folder, Flows with no Runs included, from the runs and run_nodes rows of the period.
// graphOf gives the type of a node the Flow no longer has, from the graph an older version ran.
export function flowStats(
  entries: FlowEntry[],
  rows: RunStatsRow[],
  nodeRows: RunNodeRow[],
  { days, now, graphOf, lastRuns = [], versionStarts = [], enabled = () => true, pausedBy = () => undefined }: {
    days: StatsDays; now: Date; graphOf?: (flowId: string, version: number) => Flow | undefined; lastRuns?: { flowId: string; at: string }[]
    versionStarts?: { flowId: string; version: number; at: string }[]; enabled?: (flowId: string) => boolean
    pausedBy?: (flowId: string) => FlowStats["pausedBy"]
  },
): FlowStats[] {
  // Rows may reach back further than the period, for the week before last.
  const since = sinceOf(days, now)
  const allOf = groupBy(rows, r => r.flowId)
  const runsOf = groupBy(since ? rows.filter(r => r.startedAt >= since) : rows, r => r.flowId)
  const liveOf = new Map(versionStarts.map(v => [`${v.flowId} ${v.version}`, v.at]))
  const nodesOf = groupBy(nodeRows, n => n.runId)
  const lastOf = new Map(lastRuns.map(l => [l.flowId, [l.at]]))

  return entries.flatMap(entry => {
    if (!entry.ok) return []
    const { flow } = entry
    const runs = runsOf.get(flow.id) ?? []
    const byStatus = Object.fromEntries(STATUSES.map(s => [s, runs.filter(r => r.status === s).length])) as Record<Status, number>
    const times = sortedTimes(runs)
    const total = sum(runs.map(r => r.costUsd))
    // Spent on Runs that didn't succeed, ones still going included.
    const wasted = sum(runs.filter(r => r.status !== "succeeded").map(r => r.costUsd))
    const trigger = flow.nodes.find((n): n is TriggerNode => n.type === "trigger")
    const tokens = tokensOf(runs)
    const nextRunAt = nextRunOf(trigger, now)

    const versions = [...groupBy(runs, r => r.flowVersion)].toSorted(([a], [b]) => b - a).map(([version, of]) => {
      return {
        version, runs: of.length,
        successRate: rateOf(of),
        medianSec: percentile(sortedTimes(of), 0.5),
        avgCostUsd: sum(of.map(r => r.costUsd)) / of.length,
        liveAt: liveOf.get(`${flow.id} ${version}`) ?? of.map(r => r.startedAt).toSorted()[0]!,
      }
    })

    const typeOf = (nodeId: string, version: number) =>
      (flow.nodes.find(n => n.id === nodeId) ?? graphOf?.(flow.id, version)?.nodes.find(n => n.id === nodeId))?.type ?? "unknown"
    const nodes = new Map<string, FlowStats["nodes"][number]>()
    for (const run of runs) {
      for (const n of nodesOf.get(run.id) ?? []) {
        const was = nodes.get(n.nodeId) ?? { id: n.nodeId, type: typeOf(n.nodeId, run.flowVersion), costUsd: 0, timeSec: 0, failures: 0 }
        nodes.set(n.nodeId, { ...was, costUsd: was.costUsd + n.costUsd, timeSec: was.timeSec + n.timeMs / 1000, failures: was.failures + n.failures })
      }
    }

    // The ids of every graph a Run of the period ran, so a reason naming a node since removed still reads as that node.
    const ids = new Set(flow.nodes.map(n => n.id).concat(flow.edges.map(e => e.id)))
    for (const version of new Set(runs.map(r => r.flowVersion))) {
      const graph = version === flow.version ? undefined : graphOf?.(flow.id, version)
      for (const id of [...(graph?.nodes ?? []), ...(graph?.edges ?? [])].map(x => x.id)) ids.add(id)
    }
    const endings = [...groupBy(runs.filter(r => r.reason), r => endingOf(r.reason!, ids))]
      .map(([reason, of]) => ({ reason, runs: of.length }))
      .toSorted((a, b) => b.runs - a.runs || a.reason.localeCompare(b.reason))

    const dayRuns = byDay(runs, days, now)
    const budget = budgetOf(runs, ids)

    return [{
      id: flow.id,
      name: flow.name,
      version: flow.version ?? 0,
      enabled: enabled(flow.id),
      ...withPause(pausedBy(flow.id)),
      kind: flow.kind ?? "flow",
      trigger: trigger ? { kind: trigger.source, detail: describeTrigger(trigger) } : { kind: "none", detail: "no trigger" },
      runs: runs.length,
      byStatus,
      timeSec: { median: percentile(times, 0.5), p90: percentile(times, 0.9) },
      costUsd: { total, avg: runs.length ? total / runs.length : 0, perSuccess: byStatus.succeeded ? total / byStatus.succeeded : null, wasted },
      ...(tokens && { tokens }),
      daily: dayRuns.map(d => dayStats(d.day, d.runs)),
      weekOnWeek: weekOnWeekOf(allOf.get(flow.id) ?? [], now),
      ...(budget && { budget }),
      perDay: dayRuns.map(d => d.runs.length),
      // Over all time, so a Flow that last ran before the period doesn't read as never run.
      lastRunAt: [...runs.map(r => r.startedAt), ...(lastOf.get(flow.id) ?? [])].toSorted().at(-1) ?? null,
      ...(nextRunAt && { nextRunAt }),
      versions,
      nodes: [...nodes.values()].toSorted((a, b) => b.costUsd - a.costUsd || a.id.localeCompare(b.id)),
      endings,
      reworkRuns: runs.filter(r => r.reworked).length,
    }]
  })
}

// switches reads each Flow's switch (ADR 0023); without it every Flow is on.
export type StatsSources = { flows: Pick<FlowFolder, "list">; log?: Pick<SqliteEventLog, "stats"> & Partial<Pick<SqliteEventLog, "runs" | "read">>; versions?: Pick<FlowVersions, "get">; switches?: Pick<FlowSwitch, "enabled" | "state"> }

const withPause = (pausedBy: FlowStats["pausedBy"]) => (pausedBy ? { pausedBy } : {})

// The Flow's pause, when fl0 switched it off for failing; undefined once anyone switches it.
function pauseOf(state: FlowSwitchRead): FlowStats["pausedBy"] {
  return pausedByFailures(state) ? { by: state.by ?? "fl0", runIds: state.runIds ?? [] } : undefined
}

// The log itself, not a wrapper, so reviewersOf's fold of each finished Run lasts from one request to the next.
const hasRuns = (log: NonNullable<StatsSources["log"]>): log is NonNullable<StatsSources["log"]> & ReviewLog => typeof log.runs === "function" && typeof log.read === "function"

// What GET /api/flows/stats answers, unmasked, so the route and the fl0 adapter's flowStats op give the same figures.
export async function readFlowStats({ flows, log, versions, switches }: StatsSources, days: StatsDays, now = new Date()): Promise<FlowStats[]> {
  // At least 14 days, for week on week.
  const since = days === "all" ? undefined : sinceOf(Math.max(days, 14), now)
  const { runs, nodes, lastRuns, versionStarts } = log ? log.stats({ since }) : { runs: [], nodes: [], lastRuns: [], versionStarts: [] }

  const entries = await flows.list()
  const graphOf = (id: string, version: number) => versions?.get(id, version)?.flow
  const stats = flowStats(entries, runs, nodes, {
    days, now, lastRuns, versionStarts,
    enabled: id => switches?.enabled(id) ?? true,
    pausedBy: id => (switches ? pauseOf(switches.state(id)) : undefined),
    graphOf,
  })
  if (!log || !hasRuns(log)) return stats
  // Only a Flow with an agent or a subflow, now or in a version that ran in the period, can have a reviewer, so the others' Runs go unread.
  const period = sinceOf(days, now)
  const canReview = (flow?: Flow) => !!flow?.nodes.some(n => n.type === "agent" || n.type === "subflow")
  const ranVersions = groupBy(runs.filter(r => !period || r.startedAt >= period), r => r.flowId)
  const mayReview = new Set(entries.flatMap(e => {
    if (!e.ok) return []
    const older = [...new Set((ranVersions.get(e.flow.id) ?? []).map(r => r.flowVersion))].filter(v => v !== e.flow.version)
    return canReview(e.flow) || older.some(v => canReview(graphOf(e.flow.id, v))) ? [e.flow.id] : []
  }))

  return stats.map(s => {
    const reviewers = mayReview.has(s.id) ? reviewersOf(log, s.id, { graphOf, ...(period && { since: period }) }) : []
    return reviewers.length ? { ...s, reviewers } : s
  })
}
