import { RETRY_TYPES, RUN_SOURCE, isFailure, type Flow } from "@fl0/graph"
import type { RunEventView } from "./runLog.ts"

// What GET /api/runs/:id/retry answers: where a retry would start, and why one can't yet.
// limitEdge is the Edge whose maxTraversals stopped the Run, when one did; spentEdge the loop Edge that ran out before it ended failed.
// cause and pr are what went wrong and the Run's pull request, as the server reads them for Needs you too.
// keptBy is the server's count for each Node it could start from, cut as the engine cuts, through loops, parallel branches and earlier retries.
export type RetryInfo = { retryable: boolean; from?: string; kept?: number; keptBy?: Record<string, number>; needs?: "budget"; limitEdge?: string; spentEdge?: string; reason?: string; cause?: Cause; causeText?: string; pr?: string }

// What went wrong, as Needs you and the What went wrong panel sort it: each fills the Retry form in its own way.
export type Cause = "out-of-tries" | "budget" | "merge-conflict" | "other"

// The parts of GET /api/runs/:id/limits the form reads.
export type RetryLimits = {
  spentUsd: number
  budget: { usd: number; flowUsd: number }
  nodes: Record<string, { maxAttempts?: number; flow: { maxAttempts?: number } }>
}

export type RetryForm = {
  startedNodes: { id: string; label: string }[]
  from: string
  // Where the server would start; the form leaves `from` out when this is kept.
  defaultFrom?: string
  // Beside the default Node in the list: why the retry starts there.
  fromNote: string
  // Said after a limit stop, since the loop gets its full rounds again.
  countsNote: string | null
  spentUsd: number
  currentBudgetUsd: number
  budgetUsd: number
  budgetRequired: boolean
  budgetOk(usd: number): boolean
  attemptsOf(nodeId: string): { value: number; flow: number }
  // Only these Nodes take an attempts limit; the server refuses one for any other.
  takesAttempts(nodeId: string): boolean
  // How many finished Nodes a retry from there keeps.
  kept(from: string): number
  // The ids of the Nodes the Run's failure path ran, in order: a retry doesn't undo them.
  failurePath: string[]
  // Why no retry can be sent, in the server's words when it gave them; a budget stop is fixed in the form instead.
  refusal?: string
}

const RETRYABLE = new Set(["failed", "stuck", "stopped"])

export const canRetry = (status: string) => RETRYABLE.has(status)

// The form's defaults and its checks, from the Run's events, its Flow, its limits and the server's answer.
export function retryForm({ retry, events, flow, limits, preset }: { retry: RetryInfo; events: RunEventView[]; flow: Flow; limits: RetryLimits; preset?: Cause }): RetryForm {
  const labelOf = (id: string) => flow.nodes.find(n => n.id === id)?.label || id
  const firstStart = new Map<string, number>()
  for (const e of events) if (e.kind === "node.started" && e.nodeId && !firstStart.has(e.nodeId)) firstStart.set(e.nodeId, e.seq)
  const started = [...firstStart.keys()]
  // A budget stop can come between Nodes, so the server's default may not have started yet.
  const from = retry.from ?? started.at(-1) ?? ""

  const spentUsd = limits.spentUsd
  const budgetRequired = retry.needs === "budget"
  // A budget stop needs more to spend, so the form starts half as much again above what is in force.
  const budgetUsd = budgetRequired || preset === "budget" ? Math.ceil(Math.max(limits.budget.usd, spentUsd) * 1.5) : limits.budget.usd

  const kept = (id: string) => retry.keptBy?.[id] ?? (id === retry.from ? retry.kept : undefined) ?? 0

  return {
    startedNodes: [from, ...started.filter(id => id !== from)].filter(Boolean).map(id => ({ id, label: labelOf(id) })),
    from,
    ...(retry.from && { defaultFrom: retry.from }),
    fromNote: retry.limitEdge ? "where the limit stopped it" : retry.spentEdge ? "the Decision that ran out of rounds" : "where it stopped",
    countsNote: retry.limitEdge || retry.spentEdge ? "Edge counts start again from 0" : null,
    spentUsd,
    currentBudgetUsd: limits.budget.usd,
    budgetUsd,
    budgetRequired,
    budgetOk: usd => Number.isFinite(usd) && (budgetRequired ? usd > spentUsd : usd > 0),
    attemptsOf: id => {
      const flowValue = limits.nodes[id]?.flow.maxAttempts ?? 1

      return { value: limits.nodes[id]?.maxAttempts ?? flowValue, flow: flowValue }
    },
    takesAttempts: id => {
      const type = flow.nodes.find(n => n.id === id)?.type

      return type !== undefined && RETRY_TYPES.includes(type)
    },
    kept,
    failurePath: failurePath(flow, events),
    ...(refusalOf(retry, started.length) && { refusal: refusalOf(retry, started.length) }),
  }
}

function refusalOf(retry: RetryInfo, started: number): string | undefined {
  if (!retry.retryable && retry.needs !== "budget") return retry.reason || "the server won't retry this Run"
  if (!started && !retry.from) return "no Node started in this Run, so there is nowhere to retry from"

  return undefined
}

// What the Run's error Edge (not a Node's own failure route) ran before the next retry, since a retry doesn't undo it.
function failurePath(flow: Flow, events: RunEventView[]): string[] {
  const errorEdges = new Map(flow.edges.filter(e => e.from.node === RUN_SOURCE && isFailure(e)).map(e => [e.id, e.to.node]))
  const reachedFrom = (start: string) => {
    const reached = new Set<string>()
    const queue = [start]
    while (queue.length) {
      const id = queue.shift() as string
      if (reached.has(id)) continue
      reached.add(id)
      queue.push(...flow.edges.filter(e => e.from.node === id).map(e => e.to.node))
    }

    return reached
  }
  // An End only closes the path; it does nothing a retry would need to know about.
  const acts = (id: string) => flow.nodes.find(n => n.id === id)?.type !== "end"
  const ran: string[] = []
  let path: Set<string> | undefined
  for (const e of events) {
    const to = e.kind === "edge.taken" ? errorEdges.get((e as { edgeId?: string }).edgeId ?? "") : undefined
    if (to) path = reachedFrom(to)
    else if (e.kind === "run.retried") path = undefined
    else if (path && e.kind === "node.finished" && e.nodeId && path.has(e.nodeId) && acts(e.nodeId) && !ran.includes(e.nodeId)) ran.push(e.nodeId)
  }

  return ran
}
