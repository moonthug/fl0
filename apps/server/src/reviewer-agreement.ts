import type { RunSummary } from "@fl0/db"
import type { Stamped } from "@fl0/engine"
import { SMALL_SAMPLE, prUrlOf } from "./scorecard.ts"

// How a reviewer agent's verdicts lined up with the person's first review of each Run's PR.
export type ReviewerCounts = {
  // Runs the Node gave a verdict in; paired counts those whose PR a person has reviewed since.
  runs: number
  paired: number
  agreed: number
  bothPass: number
  // The Runs where the agent approved and the person asked for changes.
  falseApproves: string[]
  falseRejects: number
  bothFail: number
  // bothPass of the PRs the person approved, and bothFail of those they sent back; null with none.
  truePassRate: number | null
  trueFailRate: number | null
  costPerRunUsd: number
}

export type ReviewerAgreement = ReviewerCounts & { nodeId: string; byVersion: (ReviewerCounts & { flowVersion: number })[] }

// runId is the Run the review started, so that Run isn't scored against it.
type Review = { approved: boolean; at: string; runId: string }
type Graph = { nodes: readonly { id: string; type: string }[] }
export type GraphOf = (flowId: string, version: number) => Graph | undefined
export type ReviewLog = { runs(): RunSummary[]; read(runId: string): Stamped[] }

// One Run folded to what the agreement needs: its PR, and each reviewer's last verdict and what the reviewer cost.
type ReviewedRun = { runId: string; flowVersion: number; startedAt: string; prUrl?: string; verdicts: { nodeId: string; approved: boolean; costUsd: number }[] }

const STATES: Record<string, boolean> = { APPROVED: true, CHANGES_REQUESTED: false }

// A finished Run's events don't change, so each log folds each Run once.
const folded = new WeakMap<object, Map<string, ReviewedRun | Review | null>>()
function memo<T extends ReviewedRun | Review | null>(log: object, key: string, fold: () => T): T {
  const seen = folded.get(log) ?? new Map<string, ReviewedRun | Review | null>()
  folded.set(log, seen)
  if (!seen.has(key)) seen.set(key, fold())

  return seen.get(key) as T
}

// A pr.review trigger's payload, told by its shape rather than by which Flow it started, so any Flow listening for reviews counts.
function reviewOf(trigger: unknown): (Review & { url: string }) | undefined {
  if (typeof trigger !== "object" || trigger === null) return undefined
  const { url, state, author, reviewId } = trigger as Record<string, unknown>
  if (typeof url !== "string" || typeof state !== "string" || typeof author !== "string" || typeof reviewId !== "string") return undefined
  // A bot's review, fl0's own included, isn't a person's.
  if (!(state in STATES) || author.endsWith("[bot]")) return undefined

  return { url, approved: STATES[state]!, at: "", runId: "" }
}

const hasReviewTrigger = (graph: Graph) => graph.nodes.some(n => n.type === "trigger" && (n as { event?: unknown }).event === "pr.review")

// Every person's review fl0 has seen since from, by PR URL, oldest first; an older one can't be the first after any Run paired.
function personReviews(log: ReviewLog, runs: RunSummary[], from: string, graphOf?: GraphOf): Map<string, Review[]> {
  const byUrl = new Map<string, Review[]>()
  for (const run of runs) {
    if (run.parent || run.startedAt < from) continue
    // A Flow whose graph has no pr.review trigger is skipped unread.
    const graph = graphOf?.(run.flowId, run.flowVersion)
    if (graph && !hasReviewTrigger(graph)) continue
    const review = memo(log, `review:${run.id}`, () => {
      const start = log.read(run.id).find(e => e.kind === "run.started")
      const found = start?.kind === "run.started" ? reviewOf(start.trigger) : undefined
      return found ? { ...found, at: start!.at, runId: run.id } : null
    }) as (Review & { url?: string }) | null
    if (!review?.url) continue
    byUrl.set(review.url, [...(byUrl.get(review.url) ?? []), review])
  }
  for (const reviews of byUrl.values()) reviews.sort((a, b) => a.at.localeCompare(b.at))

  return byUrl
}

function foldRun(log: ReviewLog, run: RunSummary, childrenOf: Map<string, RunSummary[]>, graphOf?: GraphOf): ReviewedRun {
  const verdicts = new Map<string, boolean>()
  const cost = new Map<string, number>()
  const events: Stamped[] = []
  const visit = (r: RunSummary, path: string) => {
    const graph = graphOf?.(r.flowId, r.flowVersion)
    // Without its graph every Node is taken for an agent.
    const isAgent = (id: string) => !graph || graph.nodes.some(n => n.id === id && n.type === "agent")
    const own = log.read(r.id)
    if (!path) events.push(...own)
    for (const event of own) {
      if (event.kind !== "node.finished" && event.kind !== "node.failed" && event.kind !== "node.retrying") continue
      const key = path + event.nodeId
      cost.set(key, (cost.get(key) ?? 0) + (event.costUsd ?? 0))
      const approved = event.kind === "node.finished" ? (event.output as { approved?: unknown } | null)?.approved : undefined
      if (typeof approved === "boolean" && isAgent(event.nodeId)) verdicts.set(key, approved)
    }
    for (const child of childrenOf.get(r.id) ?? []) visit(child, `${path}${child.parent!.nodeId}/`)
  }
  visit(run, "")
  const prUrl = prUrlOf(events) ?? [...childrenOf.get(run.id) ?? []].map(c => prUrlOf(log.read(c.id))).findLast(Boolean)
  return {
    runId: run.id, flowVersion: run.flowVersion, startedAt: run.startedAt,
    ...(prUrl && { prUrl }),
        // Keyed by the Node's full path, so which branches a Run took doesn't change who a reviewer is.
    verdicts: [...verdicts].map(([key, approved]) => ({ nodeId: key, approved, costUsd: cost.get(key) ?? 0 })),
  }
}

type Tally = { runs: number; costUsd: number; bothPass: number; falseApproves: string[]; falseRejects: number; bothFail: number }

function countsOf(t: Tally): ReviewerCounts {
  const paired = t.bothPass + t.falseApproves.length + t.falseRejects + t.bothFail
  const passed = t.bothPass + t.falseRejects
  const failed = t.bothFail + t.falseApproves.length

  return {
    runs: t.runs, paired, agreed: t.bothPass + t.bothFail,
    bothPass: t.bothPass, falseApproves: t.falseApproves, falseRejects: t.falseRejects, bothFail: t.bothFail,
    truePassRate: passed ? t.bothPass / passed : null,
    trueFailRate: failed ? t.bothFail / failed : null,
    costPerRunUsd: t.runs ? t.costUsd / t.runs : 0,
  }
}

// Each agent Node of the Flow, its subflows' included, whose output has a boolean approved, paired Run by Run with the person's first review of the PR made after the Run started.
export function reviewersOf(log: ReviewLog, flowId: string, { graphOf, since, last }: { graphOf?: GraphOf; since?: string; last?: number } = {}): ReviewerAgreement[] {
  const all = log.runs()
  // last keeps only the newest Runs, as fl0 scorecard --last does for its table.
  const flowRuns = all.filter(r => r.flowId === flowId && !r.parent && r.finishedAt && (!since || r.startedAt >= since)).toSorted((a, b) => a.startedAt.localeCompare(b.startedAt)).slice(last ? -last : 0)
  if (!flowRuns.length) return []
  const childrenOf = new Map<string, RunSummary[]>()
  for (const run of all.toSorted((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    if (run.parent) childrenOf.set(run.parent.runId, [...(childrenOf.get(run.parent.runId) ?? []), run])
  }
  const reviewed = flowRuns.map(run => memo(log, `run:${run.id}`, () => foldRun(log, run, childrenOf, graphOf)))
  if (!reviewed.some(r => r.verdicts.length)) return []
  const reviews = personReviews(log, all, flowRuns[0]!.startedAt, graphOf)

  const tallies = new Map<string, { total: Tally; byVersion: Map<number, Tally> }>()
  const blank = (): Tally => ({ runs: 0, costUsd: 0, bothPass: 0, falseApproves: [], falseRejects: 0, bothFail: 0 })
  for (const run of reviewed) {
    const person = run.prUrl ? reviews.get(run.prUrl)?.find(r => r.runId !== run.runId && r.at >= run.startedAt) : undefined
    for (const verdict of run.verdicts) {
      const node = tallies.get(verdict.nodeId) ?? { total: blank(), byVersion: new Map() }
      tallies.set(verdict.nodeId, node)
      const version = node.byVersion.get(run.flowVersion) ?? blank()
      node.byVersion.set(run.flowVersion, version)
      for (const t of [node.total, version]) {
        t.runs++
        t.costUsd += verdict.costUsd
        if (!person) continue
        if (verdict.approved && person.approved) t.bothPass++
        else if (verdict.approved) t.falseApproves.push(run.runId)
        else if (person.approved) t.falseRejects++
        else t.bothFail++
      }
    }
  }

  // A Node reads by its own id, unless two reviewers anywhere in the report share it.
  const bare = (key: string) => key.split("/").at(-1)!
  const shared = (key: string) => [...tallies.keys()].filter(k => bare(k) === bare(key)).length > 1

  return [...tallies].map(([key, { total, byVersion }]) => ({
    nodeId: shared(key) ? key : bare(key),
    ...countsOf(total),
    byVersion: [...byVersion].toSorted(([a], [b]) => b - a).map(([flowVersion, t]) => ({ flowVersion, ...countsOf(t) })),
  }))
}

// A share of a count, as "n of m" below SMALL_SAMPLE, as the scorecard prints its small samples.
export function rateText(count: number, of: number): string {
  if (!of) return "-"

  return of < SMALL_SAMPLE ? `${count} of ${of}` : `${Math.round((count / of) * 100)}%`
}

// The false approves a line has room for; the rest are counted.
const SHOWN_RUNS = 5

// The block `fl0 scorecard` prints under its table: each reviewer agent's total, then a line per Flow version, the slices the Flows page shows.
export function formatReviewers(rows: ReviewerAgreement[]): string[] {
  if (!rows.length) return []
  const falseText = (ids: string[]) => (ids.length ? `${ids.length} (${ids.slice(0, SHOWN_RUNS).join(", ")}${ids.length > SHOWN_RUNS ? ", …" : ""})` : "0")
  const line = (label: string, c: ReviewerCounts) => [
    label,
    String(c.paired),
    rateText(c.agreed, c.paired),
    rateText(c.bothPass, c.bothPass + c.falseRejects),
    rateText(c.bothFail, c.bothFail + c.falseApproves.length),
    falseText(c.falseApproves),
    `$${c.costPerRunUsd.toFixed(2)}`,
  ]
  const table = [
    ["node", "paired", "agreed", "✓ pass", "✗ fail", "false ✓", "$/run"],
    ...rows.flatMap(r => [line(r.nodeId, r), ...r.byVersion.map(v => line(`  v${v.flowVersion}`, v))]),
  ]
  const widths = table[0]!.map((_, column) => Math.max(...table.map(cells => cells[column]!.length)))

  return ["Reviewers, against the person's first PR review", ...table.map(cells => cells.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd())]
}
