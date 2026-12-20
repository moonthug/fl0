import { useCallback, useEffect, useState } from "react"
import { api, type LimitsInForce } from "./api.ts"
import type { RunEventView } from "./runLog.ts"

// Events that change what a Run has spent or the limits in force, so the limits are read again when one arrives.
const CHANGES = new Set(["run.limits", "node.finished", "node.failed", "node.retrying", "run.finished"])
export const limitsVersion = (events: RunEventView[]) => events.filter(e => CHANGES.has(e.kind)).length

// A Run's limits in force, read again when `version` moves or refresh is called; undefined until read or if they can't be.
export function useLimits(runId: string, version: unknown = 0): { limits?: LimitsInForce; refresh(): void } {
  const [limits, setLimits] = useState<LimitsInForce>()
  const [asked, setAsked] = useState(0)

  useEffect(() => {
    let live = true
    api.limits(runId).then(l => live && setLimits(l)).catch(() => {})

    return () => { live = false }
  }, [runId, version, asked])

  return { limits, refresh: useCallback(() => setAsked(n => n + 1), []) }
}

// Dollars as a person writes them: $25, but $11.20.
export const usd = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`)

// The local time a limit was changed, as 21:14.
export function clockOf(at: string): string {
  const d = new Date(at)

  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

// What a Node has spent in a Run, from the cost its events carry.
export function nodeSpentUsd(events: RunEventView[], nodeId: string): number {
  return events.reduce((sum, e) => (e.nodeId === nodeId && "costUsd" in e && typeof e.costUsd === "number" ? sum + e.costUsd : sum), 0)
}
