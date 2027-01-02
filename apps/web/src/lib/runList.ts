import type { Period, RunsFilter } from "./route.ts"
import type { RunSummary } from "./runLog.ts"

// A Run with the child Runs its subflow Nodes started, oldest first; depth is how far it's indented, capped at MAX_DEPTH.
// orphan marks a child Run listed on its own, as its parent isn't loaded or is filtered out.
export type Family = { run: RunSummary; children: Family[]; depth: number; orphan?: true }

// The Runs page's two lists: families still going or waiting on a person, and those that ended, each newest first.
export type RunGroups = { active: Family[]; ended: Family[] }

const ACTIVE = new Set(["running", "waiting"])

export const isActive = (run: RunSummary) => ACTIVE.has(run.status)

const newestFirst = (a: RunSummary, b: RunSummary) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0)

export const MAX_DEPTH = 2

// The top-level rows, newest first: each Run keep passes with its children under it, and a child keep passes whose parent isn't listed.
// A child stays with a parent that is listed, whether or not keep passes it.
export function buildFamilies(runs: RunSummary[], keep: (run: RunSummary) => boolean = () => true): Family[] {
  const byId = new Map(runs.map(r => [r.id, r]))
  const kids = new Map<string, RunSummary[]>()
  for (const run of runs) if (run.parent && byId.has(run.parent.runId)) kids.set(run.parent.runId, [...kids.get(run.parent.runId) ?? [], run])
  const grow = (run: RunSummary, depth: number, seen: Set<string>): Family[] => (kids.get(run.id) ?? [])
    .filter(c => !seen.has(c.id))
    .sort((a, b) => -newestFirst(a, b))
    .map(c => ({ run: c, depth: Math.min(depth, MAX_DEPTH), children: grow(c, depth + 1, new Set([...seen, c.id])) }))
  // A Run is shown if it's a top-level row or sits under one that is.
  const memo = new Map<string, boolean>()
  const shown = (run: RunSummary, seen = new Set<string>()): boolean => {
    if (memo.has(run.id)) return memo.get(run.id)!
    const parent = run.parent && byId.get(run.parent.runId)
    const result = parent && !seen.has(parent.id) && shown(parent, new Set([...seen, run.id])) ? true : keep(run)
    memo.set(run.id, result)

    return result
  }
  const nested = (run: RunSummary) => {
    const parent = run.parent && byId.get(run.parent.runId)

    return Boolean(parent && shown(parent))
  }

  return [...runs].sort(newestFirst).filter(r => !nested(r) && keep(r)).map(r => ({
    run: r, depth: 0, children: grow(r, 1, new Set([r.id])), ...(r.parent && { orphan: true as const }),
  }))
}

// The family's descendants in the order the list shows them: each child, then its own.
export const flatten = (family: Family): Family[] => family.children.flatMap(c => [c, ...flatten(c)])

// A subflow Node's child Runs under one parent: a round for each visit, or for each item where the Node runs a list.
export type Subflow = { key: string; flowId: string; rounds: Family[]; items: boolean }

// A family's child Runs by the subflow Node that started them, in the order the Nodes first ran.
export function subflowsOf(family: Family): Subflow[] {
  const byKey = new Map<string, Subflow>()

  for (const child of family.children) {
    const { flowId, parent } = child.run
    const key = `${family.run.id}/${parent?.nodeId}/${flowId}`
    const subflow = byKey.get(key) ?? { key, flowId, rounds: [], items: false }
    subflow.rounds.push(child)
    subflow.items ||= Boolean(parent?.index)
    byKey.set(key, subflow)
  }

  return [...byKey.values()]
}

// What a child Run is called within its subflow: "Round 2", "Item 3", or "Item 3, round 2".
export function roundName(run: RunSummary, items: boolean): string {
  const { index = 0, visit = 0 } = run.parent ?? {}
  if (!items) return `Round ${visit + 1}`

  return visit ? `Item ${index + 1}, round ${visit + 1}` : `Item ${index + 1}`
}

export type Tone = "going" | "waiting" | "good" | "again" | "bad" | "idle"

// A Run can succeed by asking for more work, which only its outcome's words say.
const ASKS_AGAIN = /^(changes (asked|requested|needed)|rejected|declined|not approved)/i

export function toneOf(run: RunSummary): Tone {
  switch (run.status) {
    case "running": return "going"
    // Yellow asks a person for something; a usage limit's reset needs nobody.
    case "waiting": return run.pausedUntil ? "idle" : "waiting"
    case "succeeded": return ASKS_AGAIN.test(run.outcome ?? "") ? "again" : "good"
    case "failed": return "bad"
    default: return "idle"
  }
}

export const familyActive = (family: Family) => isActive(family.run) || flatten(family).some(f => isActive(f.run))

export function groupRuns(runs: RunSummary[], keep?: (run: RunSummary) => boolean): RunGroups {
  const families = buildFamilies(runs, keep)

  return { active: families.filter(familyActive), ended: families.filter(f => !familyActive(f)) }
}

// The Runs tab's badge: families in progress, not each child Run.
export const activeFamilies = (runs: RunSummary[]) => groupRuns(runs).active.length

// A later visit of the same subflow Node is round 2, 3, …; the first has no round.
export const roundOf = (run: RunSummary): number | undefined => (run.parent?.visit ? run.parent.visit + 1 : undefined)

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
  a.spentUsd === b.spentUsd && a.outcome === b.outcome && a.parent?.runId === b.parent?.runId && a.budgetUsd === b.budgetUsd && a.flowBudgetUsd === b.flowBudgetUsd &&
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
