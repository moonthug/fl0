import type { Period, RunsFilter } from "./route.ts"
import type { RunSummary } from "./runLog.ts"

// The Runs page's two lists: Runs still going or waiting on a person, and those that ended, each newest first.
export type RunGroups = { active: RunSummary[]; ended: RunSummary[] }

const ACTIVE = new Set(["running", "waiting"])

export const isActive = (run: RunSummary) => ACTIVE.has(run.status)

const newestFirst = (a: RunSummary, b: RunSummary) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0)

export function groupRuns(runs: RunSummary[]): RunGroups {
  const sorted = [...runs].sort(newestFirst)

  return { active: sorted.filter(isActive), ended: sorted.filter(r => !isActive(r)) }
}

// How long the Run took, or has been going; undefined for an ended Run that never recorded its end.
export function runDurationMs(run: RunSummary, now: number): number | undefined {
  const started = Date.parse(run.startedAt)
  if (run.finishedAt) return Math.max(0, Date.parse(run.finishedAt) - started)

  return isActive(run) ? Math.max(0, now - started) : undefined
}

// "3m ago": one unit, as the list only needs a rough when.
export function timeAgo(at: string, now: number): string {
  const s = Math.floor((now - Date.parse(at)) / 1000)
  if (s < 5) return "now"
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`

  return `${Math.floor(s / 86400)}d ago`
}

// "17:13" today, "28 Dec 17:13" on another day, in local time.
export function clockTime(at: string, now: number): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })

  return date.toDateString() === new Date(now).toDateString() ? time : `${date.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`
}

// The first moment of a period, counted in UTC days as the Flow stats count it; undefined for all time.
export function periodStart(days: Period | undefined, now: number): number | undefined {
  if (!days || days === "all") return undefined

  return (Math.floor(now / 86_400_000) - Number(days) + 1) * 86_400_000
}

// Whether a Run is among those a filter narrows to, as GET /api/runs decides it, so the Runs held show before the server answers.
export function matchesRun({ flow, ending, days, find = "", status = [] }: RunsFilter, flowNames: Record<string, string>, now: number): (run: RunSummary) => boolean {
  const since = periodStart(days, now) ?? -Infinity
  const words = find.toLowerCase().split(/\s+/).filter(Boolean)

  return run => {
    if (flow && run.flowId !== flow) return false
    if (ending && run.ending !== ending) return false
    if (status.length && !status.some(s => s === run.status || (s === "running" && isActive(run)))) return false
    if (Date.parse(run.startedAt) < since) return false
    const fields = [run.subject, run.id, run.flowId, flowNames[run.flowId]].map(f => f?.toLowerCase() ?? "")

    return words.every(word => fields.some(f => f.includes(word)))
  }
}

export const shortId = (id: string) => id.slice(0, 8)

// The Flows the Runs ran on, in name order, for the list's filter.
export function flowsOf(runs: RunSummary[], flowNames: Record<string, string>): { id: string; name: string }[] {
  const ids = [...new Set(runs.map(r => r.flowId))]

  return ids.map(id => ({ id, name: flowNames[id] ?? id })).sort((a, b) => a.name.localeCompare(b.name))
}

const sameRun = (a: RunSummary, b: RunSummary) =>
  a.id === b.id && a.flowId === b.flowId && a.flowVersion === b.flowVersion && a.status === b.status &&
  a.startedAt === b.startedAt && a.finishedAt === b.finishedAt && a.subject === b.subject && a.reason === b.reason && a.ending === b.ending &&
  a.spentUsd === b.spentUsd && a.budgetUsd === b.budgetUsd && a.flowBudgetUsd === b.flowBudgetUsd &&
  a.lastEventAt === b.lastEventAt && a.retries === b.retries

// prev with each Run of changed put in its place, newest first, keeping the Runs it doesn't name: a page or a poll only adds to the list.
// prev itself when nothing changed, so a poll doesn't re-render the list.
export function mergeRuns(prev: RunSummary[], changed: RunSummary[]): RunSummary[] {
  const byId = new Map(prev.map(r => [r.id, r]))
  let different = false
  for (const run of changed) {
    const old = byId.get(run.id)
    if (old && sameRun(old, run)) continue
    byId.set(run.id, run)
    different = true
  }

  return different ? [...byId.values()].sort(newestFirst) : prev
}
