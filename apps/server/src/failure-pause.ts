import type { RunEnd } from "@fl0/db"
import type { FlowSwitchRead } from "./flow-switch.ts"

export type PauseSwitch = {
  state: (flowId: string) => FlowSwitchRead
  set: (flowId: string, enabled: boolean, by: string, runIds?: string[]) => unknown
}

export type CheckFailures = {
  flowId: string
  // The Flow's own policy.pauseAfterFailures, and fl0.yaml's flows.pauseAfterFailures under it.
  policy?: number
  fallback?: number
  switches: PauseSwitch
  ends: (flowId: string, query: { since?: string; limit: number }) => RunEnd[]
  note?: (message: string, runIds: string[]) => void
}

// Switches a Flow off once its newest Runs, by end time, are limit failures in a row (ADR 0034).
// Only Runs ended since the switch was last set count, so switching the Flow on starts the count again.
export function checkFailures({ flowId, policy, fallback, switches, ends, note }: CheckFailures): string[] | undefined {
  const limit = policy ?? fallback
  if (!limit) return
  const state = switches.state(flowId)
  if (!state.enabled) return
  const recent = ends(flowId, { ...(state.at && { since: state.at }), limit })
  const streak = recent.findIndex(r => r.status !== "failed")
  const failed = (streak === -1 ? recent : recent.slice(0, streak)).map(r => r.id)
  if (failed.length < limit) return
  switches.set(flowId, false, `fl0 (${failed.length} failed Runs in a row)`, failed)
  note?.(`${flowId} is switched off after ${failed.length} failed Runs in a row: ${failed.join(", ")}`, failed)

  return failed
}
