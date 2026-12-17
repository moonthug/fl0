import { isActive, runDurationMs } from "./runList.ts"
import { flowRuns, type RunEventView, type RunSummary } from "./runLog.ts"
import { overlayOf } from "./runOverlay.ts"

// One finished Run on the Flow's history chart.
export type RunPoint = {
  id: string
  // What the Run was about, such as its ticket.
  subject?: string
  status: string
  startedAt: string
  durationMs: number
  costUsd: number
}

// How many of a Flow's newest finished Runs the chart holds: each costs a read of its events.
export const HISTORY_RUNS = 50

// The Flow's Runs that have ended, oldest first, so the chart reads left to right in time.
export function finishedRuns(runs: RunSummary[], flowId: string): RunSummary[] {
  return flowRuns(runs, flowId).filter(r => !isActive(r) && r.finishedAt).slice(0, HISTORY_RUNS).reverse()
}

// Cost is not in the summary, so it is added up from the Run's events.
export function runPoint(run: RunSummary, events: RunEventView[]): RunPoint {
  return {
    id: run.id,
    ...(run.subject ? { subject: run.subject } : {}),
    status: run.status,
    startedAt: run.startedAt,
    durationMs: runDurationMs(run, 0) ?? 0,
    costUsd: overlayOf(run.id, events).costUsd,
  }
}

// The ways a Run ends, in the legend's order.
export const OUTCOMES = ["succeeded", "failed", "stuck", "stopped"] as const

export type Outcome = (typeof OUTCOMES)[number]

// Full class strings, so Tailwind sees them whole.
export const OUTCOME_CLASS: Record<Outcome, string> = {
  succeeded: "fill-success",
  failed: "fill-error",
  stuck: "fill-warning",
  stopped: "fill-base-content/50",
}

// A status the chart doesn't know takes the neutral colour rather than none.
export const outcomeClass = (status: string): string => OUTCOME_CLASS[status as Outcome] ?? OUTCOME_CLASS.stopped

// Where count points sit, evenly from one end to the other; a lone point sits in the middle.
export function spread(count: number, from: number, to: number): number[] {
  if (count === 1) return [(from + to) / 2]

  return Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1))
}

// Where a value sits between the baseline (zero) and the top (the largest value), so heights compare honestly.
export function rise(value: number, max: number, baseline: number, top: number): number {
  return max > 0 ? baseline + ((top - baseline) * value) / max : baseline
}

export const formatCost = (usd: number): string => `$${usd.toFixed(2)}`
