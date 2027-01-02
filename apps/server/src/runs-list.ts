import type { RunSummary } from "@fl0/db"
import { resetText } from "./usage-limits.ts"

// One line per run for `fl0 runs`: the full id, so it can be passed to `fl0 stop`, and any overrun, so it isn't missed.
export function describeRuns(runs: RunSummary[]): string[] {
  if (!runs.length) return ["no runs yet"]

  return runs.map(r => {
    const waits = r.pausedUntil ? `${r.status} until ${resetText(r.pausedUntil)}` : r.status
    const status = r.overspentUsd ? `${r.status}, over budget by $${r.overspentUsd.toFixed(2)}` : waits

    return `${r.id}  ${r.flowId} v${r.flowVersion}  ${status}  $${(r.costUsd ?? 0).toFixed(2)}  ${r.startedAt}`
  })
}
