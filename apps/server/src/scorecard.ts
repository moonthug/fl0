import type { RunSummary } from "@fl0/db"
import type { RunStatus, Stamped } from "@fl0/engine"

// What became of a PR a Run opened: the outcome a person grades a ticket-to-PR Flow by.
export type PrOutcome = "merged" | "closed" | "open"

// One finished Run, folded from its events into what the scorecard compares.
export type ScoredRun = {
  flowVersion: number
  // The graph the Run started on; Runs from before Runs named it have none.
  flowHash?: string
  status: RunStatus
  costUsd: number
  durationMs: number
  // The node a Run that didn't succeed ended at.
  endedAt?: string
  prUrl?: string
  // The version the Run started on, when foldEquivalent scored it with an older version that has the same graph.
  sameAs?: number
}

export type Spread = { median: number; p90: number }

// One Flow version's finished Runs.
export type ScorecardRow = {
  flowVersion: number
  // Set when the Runs named their graph, so two graphs saved under one version score apart.
  flowHash?: string
  runs: number
  statuses: Record<RunStatus, number>
  // statuses says how the Runs ended there: failed at it, stuck in it, or stopped while on it.
  endings: { nodeId: string; runs: number; statuses: Partial<Record<RunStatus, number>> }[]
  costUsd: Spread
  durationMs: Spread
  // runs is how many opened a PR; unknown is how many of those PRs couldn't be read.
  prs: { runs: number; merged: number; closed: number; open: number; unknown: number }
  // The versions folded into this row by foldEquivalent, when there is more than one.
  versions?: number[]
}

// Below this many Runs a percentage claims more than the sample knows, so counts are printed.
export const SMALL_SAMPLE = 5

// GitHub is read a few PRs at a time, so a long history neither crawls nor trips a rate limit.
const LOOKUPS_AT_ONCE = 8

const STATUSES: RunStatus[] = ["succeeded", "failed", "stuck", "stopped"]
const PR_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g

const isFinished = (run: RunSummary): run is RunSummary & { status: RunStatus; finishedAt: string } =>
  run.finishedAt !== undefined && (STATUSES as string[]).includes(run.status)

// A Flow's finished Runs, newest first as the event log lists them; last keeps only the newest of them.
export function finishedRunsOf(runs: RunSummary[], flowId: string, last?: number): RunSummary[] {
  return runs.filter(run => run.flowId === flowId && isFinished(run)).slice(0, last)
}

export function parsePrUrl(url: string): { repo: string; number: number } | undefined {
  const [match] = url.matchAll(PR_URL)

  return match && { repo: match[1]!, number: Number(match[2]) }
}

// The part of the GitHub adapter's readPullRequest op the scorecard uses.
export type PrReadOp = { input: { parse(input: unknown): unknown }; run(input: never, opts: { key: string; signal: AbortSignal }): Promise<unknown> }

// What became of a PR, by the op that reads it; timeoutSec 0 because merged and open are known before GitHub works out mergeability.
export function prStateFrom(op: PrReadOp | undefined): (url: string) => Promise<PrOutcome | undefined> {
  return async url => {
    const pr = parsePrUrl(url)
    if (!pr || !op) return undefined
    // A read has no side effect to key, so any key will do.
    const read = { key: `scorecard:${url}`, signal: AbortSignal.timeout(60_000) }
    const { open, merged } = await op.run(op.input.parse({ ...pr, timeoutSec: 0 }) as never, read) as { open: boolean; merged: boolean }

    return merged ? "merged" : open ? "open" : "closed"
  }
}

// One read per PR for the life of the process, so the canvas doesn't call GitHub on every render; a failed read is forgotten so the next one retries.
export function cachedPrState(prState: (url: string) => Promise<PrOutcome | undefined>): (url: string) => Promise<PrOutcome | undefined> {
  const seen = new Map<string, Promise<PrOutcome | undefined>>()

  return url => {
    const known = seen.get(url)
    if (known) return known
    const read = prState(url)
    seen.set(url, read)
    read.catch(() => seen.delete(url))

    return read
  }
}

export function scoreRun(summary: RunSummary, events: Stamped[]): ScoredRun {
  if (!isFinished(summary)) throw new Error(`run ${summary.id} has not finished`)
  let costUsd = 0
  let failedAt: string | undefined
  let lastNode: string | undefined
  let prUrl: string | undefined

  for (const event of events) {
    // A retried attempt was paid for too, as was the one that failed.
    if (event.kind === "node.finished" || event.kind === "node.failed" || event.kind === "node.retrying") costUsd += event.costUsd ?? 0
    if (event.kind === "node.failed") failedAt = event.nodeId
    if (event.kind === "node.started" || event.kind === "node.finished" || event.kind === "node.timed-out" || event.kind === "node.waiting") lastNode = event.nodeId
    if (event.kind === "node.finished") {
      // No Flow says which node opens its PR, so every output is searched and the last URL wins.
      const text = typeof event.output === "string" ? event.output : JSON.stringify(event.output) ?? ""
      prUrl = text.match(PR_URL)?.at(-1) ?? prUrl
    }
  }
  const endedAt = summary.status === "succeeded" ? undefined : failedAt ?? lastNode

  return {
    flowVersion: summary.flowVersion,
    ...(summary.flowHash && { flowHash: summary.flowHash }),
    status: summary.status,
    costUsd,
    durationMs: Date.parse(summary.finishedAt) - Date.parse(summary.startedAt),
    ...(endedAt !== undefined && { endedAt }),
    ...(prUrl !== undefined && { prUrl }),
  }
}

// Nearest rank: the value a real Run had, with no interpolation to invent one in a small sample.
function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0
}

function spread(values: number[]): Spread {
  const sorted = values.toSorted((a, b) => a - b)

  return { median: percentile(sorted, 0.5), p90: percentile(sorted, 0.9) }
}

// Each distinct PR is read once; one that can't be read is left out, and counts as unknown.
async function readOutcomes(urls: string[], prState: (url: string) => Promise<PrOutcome | undefined>): Promise<Map<string, PrOutcome>> {
  const outcomes = new Map<string, PrOutcome>()
  for (let i = 0; i < urls.length; i += LOOKUPS_AT_ONCE) {
    await Promise.all(urls.slice(i, i + LOOKUPS_AT_ONCE).map(async url => {
      const outcome = await prState(url).catch(() => undefined)
      if (outcome) outcomes.set(url, outcome)
    }))
  }

  return outcomes
}

// Each Run scored with the oldest version that has its graph, so versions that are the same graph (≡) make one row; a Run whose graph can't be told is left alone.
export function foldEquivalent(runs: ScoredRun[], graphs: { version: number; hash: string | null }[]): ScoredRun[] {
  return runs.map(run => {
    const own = graphs.filter(g => g.version === run.flowVersion)
    const hash = run.flowHash ?? (own.length === 1 ? own[0]!.hash : null)
    const same = hash ? graphs.filter(g => g.hash === hash).map(g => g.version) : []
    if (!hash || !same.length) return run

    return { ...run, flowVersion: Math.min(...same), flowHash: hash, sameAs: run.flowVersion }
  })
}

// One row per Flow version and graph, oldest version first, so each reads against the one before it.
export async function buildScorecard(runs: ScoredRun[], prState: (url: string) => Promise<PrOutcome | undefined>): Promise<ScorecardRow[]> {
  const outcomes = await readOutcomes([...new Set(runs.flatMap(run => run.prUrl ?? []))], prState)
  const byGraph = new Map<string, ScoredRun[]>()
  for (const run of runs) {
    const key = `${run.flowVersion}:${run.flowHash ?? ""}`
    byGraph.set(key, [...(byGraph.get(key) ?? []), run])
  }
  const groups = [...byGraph.values()].toSorted(([a], [b]) => a!.flowVersion - b!.flowVersion || (a!.flowHash ?? "").localeCompare(b!.flowHash ?? ""))

  return groups.map(versionRuns => {
    const { flowVersion, flowHash } = versionRuns[0]!
    const statuses: Record<RunStatus, number> = { succeeded: 0, failed: 0, stuck: 0, stopped: 0 }
    const endings = new Map<string, Partial<Record<RunStatus, number>>>()
    const prs = { runs: 0, merged: 0, closed: 0, open: 0, unknown: 0 }
    const versions = [...new Set(versionRuns.map(run => run.sameAs ?? run.flowVersion))].toSorted((a, b) => a - b)
    for (const run of versionRuns) {
      statuses[run.status]++
      if (run.endedAt !== undefined) {
        const how = endings.get(run.endedAt) ?? {}
        endings.set(run.endedAt, { ...how, [run.status]: (how[run.status] ?? 0) + 1 })
      }
      if (run.prUrl !== undefined) {
        prs.runs++
        prs[outcomes.get(run.prUrl) ?? "unknown"]++
      }
    }

    return {
      flowVersion,
      ...(flowHash && { flowHash }),
      runs: versionRuns.length,
      statuses,
      endings: [...endings].map(([nodeId, how]) => ({ nodeId, runs: Object.values(how).reduce((a, b) => a + b, 0), statuses: how })).toSorted((a, b) => b.runs - a.runs),
      costUsd: spread(versionRuns.map(run => run.costUsd)),
      durationMs: spread(versionRuns.map(run => run.durationMs)),
      prs,
      ...(versions.length > 1 && { versions }),
    }
  })
}

const share = (count: number, of: number) => (of < SMALL_SAMPLE ? `${count}/${of}` : `${Math.round((count / of) * 100)}%`)

function duration(ms: number): string {
  const sec = Math.round(ms / 1000)
  if (sec < 60) return `${sec}s`
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${sec % 60}s`

  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`
}

const both = (s: Spread, show: (n: number) => string) => `${show(s.median)} / ${show(s.p90)}`

// The table `fl0 scorecard` prints: a header, then a row per Flow version and graph.
export function formatScorecard(rows: ScorecardRow[]): string[] {
  if (!rows.length) return ["no finished runs"]
  const rowsOf = (version: number) => rows.filter(row => row.flowVersion === version).length
  // A hash only tells rows apart when a version has two, so a log without hashes prints as it always has.
  const label = (row: ScorecardRow) => `v${row.flowVersion}${row.flowHash && rowsOf(row.flowVersion) > 1 ? `·${row.flowHash.slice(0, 7)}` : ""}`

  const table = [
    ["version", "runs", ...STATUSES, "ended at", "cost med / p90", "time med / p90", "PRs merged", "closed", "open"],
    ...rows.map(row => {
      const top = row.endings[0]
      const pr = (count: number) => (row.prs.runs ? share(count, row.prs.runs) : "-")

      return [
        label(row),
        String(row.runs),
        ...STATUSES.map(status => share(row.statuses[status], row.runs)),
        top ? `${top.nodeId} (${top.runs})` : "-",
        both(row.costUsd, usd => `$${usd.toFixed(2)}`),
        both(row.durationMs, duration),
        pr(row.prs.merged),
        pr(row.prs.closed),
        pr(row.prs.open) + (row.prs.unknown ? ` (${row.prs.unknown} unread)` : ""),
      ]
    }),
  ]
  const widths = table[0]!.map((_, column) => Math.max(...table.map(cells => cells[column]!.length)))

  // Only the run count is a bare number, so it alone is right-aligned.
  return table.map(cells => cells.map((cell, column) => (column === 1 ? cell.padStart(widths[column]!) : cell.padEnd(widths[column]!))).join("  ").trimEnd())
}
