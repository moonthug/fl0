import type { RunSummary } from "@fl0/db"

// One line per run for `fl0 runs`: the full id, so it can be passed to `fl0 stop`, and any overrun, so it isn't missed.
export function describeRuns(runs: RunSummary[]): string[] {
  if (!runs.length) return ["no runs yet"]

  return runs.map(r => {
    const status = r.overspentUsd ? `${r.status}, over budget by $${r.overspentUsd.toFixed(2)}` : r.status

    return `${r.id}  ${r.flowId} v${r.flowVersion}  ${status}  $${(r.costUsd ?? 0).toFixed(2)}  ${r.startedAt}`
  })
}
