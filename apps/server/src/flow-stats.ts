import type { FlowVersions, RunNodeRow, RunStatsRow, SqliteEventLog, Tokens } from "@fl0/db"
import type { Flow } from "@fl0/graph"
import { Cron } from "croner"
import type { FlowSwitch } from "./flow-switch.ts"
import { describeTrigger, type FlowEntry, type FlowFolder } from "./flows.ts"

const DAY = 24 * 60 * 60 * 1000
const STATUSES = ["succeeded", "failed", "stuck", "stopped", "running", "waiting"] as const
type Status = (typeof STATUSES)[number]

export type StatsDays = 7 | 30 | "all"

export type FlowStats = {
  id: string
  name: string
  version: number
  enabled: boolean
  trigger: { kind: string; detail: string }
  runs: number
  byStatus: Record<Status, number>
  timeSec: { median: number | null; p90: number | null }
  costUsd: { total: number; avg: number; perSuccess: number | null; wasted: number }
  tokens?: Tokens
  // Runs per UTC day, oldest first, not the viewer's local day.
  perDay: number[]
  lastRunAt: string | null
  nextRunAt?: string
  versions: { version: number; runs: number; successRate: number | null; medianSec: number | null; avgCostUsd: number }[]
  nodes: { id: string; type: string; costUsd: number; timeSec: number; failures: number }[]
  endings: { reason: string; runs: number }[]
  reworkRuns: number
}

const startOfDay = (ms: number) => Math.floor(ms / DAY) * DAY

// The start of the period's first UTC day; none for all.
const sinceOf = (days: StatsDays, now: Date) => (days === "all" ? undefined : new Date(startOfDay(now.getTime()) - (days - 1) * DAY).toISOString())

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

function perDayOf(runs: RunStatsRow[], days: StatsDays, now: Date): number[] {
  const today = startOfDay(now.getTime())
  const first = days === "all" ? (runs.length ? startOfDay(runs.reduce((min, r) => Math.min(min, Date.parse(r.startedAt)), Infinity)) : today + DAY) : today - (days - 1) * DAY
  const counts = Array.from({ length: Math.max(0, Math.round((today - first) / DAY) + 1) }, () => 0)
  for (const run of runs) {
    const i = Math.round((startOfDay(Date.parse(run.startedAt)) - first) / DAY)
    if (i >= 0 && i < counts.length) counts[i]!++
  }

  return counts
}

function tokensOf(runs: RunStatsRow[]): Tokens | undefined {
  const recorded = runs.flatMap(r => (r.tokens ? [r.tokens] : []))
  if (!recorded.length) return undefined

  return { input: sum(recorded.map(t => t.input)), output: sum(recorded.map(t => t.output)), cacheRead: sum(recorded.map(t => t.cacheRead)), cacheWrite: sum(recorded.map(t => t.cacheWrite)) }
}

const sortedTimes = (runs: RunStatsRow[]) => runs.filter(r => r.finishedAt).map(timeSecOf).toSorted((a, b) => a - b)

// One entry per valid Flow in the folder, Flows with no Runs included, from the runs and run_nodes rows of the period.
// graphOf gives the type of a node the Flow no longer has, from the graph an older version ran.
export function flowStats(
  entries: FlowEntry[],
  rows: RunStatsRow[],
  nodeRows: RunNodeRow[],
  { days, now, graphOf, lastRuns = [], enabled = () => true }: { days: StatsDays; now: Date; graphOf?: (flowId: string, version: number) => Flow | undefined; lastRuns?: { flowId: string; at: string }[]; enabled?: (flowId: string) => boolean },
): FlowStats[] {
  const runsOf = groupBy(rows, r => r.flowId)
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
      const finished = of.filter(r => r.finishedAt)
      return {
        version, runs: of.length,
        successRate: finished.length ? finished.filter(r => r.status === "succeeded").length / finished.length : null,
        medianSec: percentile(sortedTimes(of), 0.5),
        avgCostUsd: sum(of.map(r => r.costUsd)) / of.length,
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

    return [{
      id: flow.id,
      name: flow.name,
      version: flow.version ?? 0,
      enabled: enabled(flow.id),
      trigger: trigger ? { kind: trigger.source, detail: describeTrigger(trigger) } : { kind: "none", detail: "no trigger" },
      runs: runs.length,
      byStatus,
      timeSec: { median: percentile(times, 0.5), p90: percentile(times, 0.9) },
      costUsd: { total, avg: runs.length ? total / runs.length : 0, perSuccess: byStatus.succeeded ? total / byStatus.succeeded : null, wasted },
      ...(tokens && { tokens }),
      perDay: perDayOf(runs, days, now),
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
export type StatsSources = { flows: Pick<FlowFolder, "list">; log?: Pick<SqliteEventLog, "stats">; versions?: Pick<FlowVersions, "get">; switches?: Pick<FlowSwitch, "enabled"> }

// What GET /api/flows/stats answers, unmasked, so the route and the fl0 adapter's flowStats op give the same figures.
export async function readFlowStats({ flows, log, versions, switches }: StatsSources, days: StatsDays, now = new Date()): Promise<FlowStats[]> {
  const { runs, nodes, lastRuns } = log ? log.stats({ since: sinceOf(days, now) }) : { runs: [], nodes: [], lastRuns: [] }

  return flowStats(await flows.list(), runs, nodes, {
    days, now, lastRuns,
    enabled: id => switches?.enabled(id) ?? true,
    graphOf: (id, version) => versions?.get(id, version)?.flow,
  })
}
