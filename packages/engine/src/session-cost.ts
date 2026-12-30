import type { RunEvent, Stamped } from "./events.ts"

type Attempt = Stamped<Extract<RunEvent, { kind: "node.finished" | "node.failed" | "node.retrying" }>>

const isAttempt = (e: Stamped): e is Attempt => e.kind === "node.finished" || e.kind === "node.failed" || e.kind === "node.retrying"

// The running total a session had reached by the last of one Node's events, given oldest first; undefined when none recorded any.
// Without a sessionUsd the attempt's costUsd is that total: it was the session's first, or its log is from before the two were told apart.
export function sessionTotalOf(events: Stamped[], sessionId: string): number | undefined {
  let latest: string | undefined
  let total: number | undefined

  for (const e of events.filter(isAttempt)) {
    const usd = e.sessionUsd ?? e.costUsd
    // Older logs name no session on node.failed: it had resumed the one before it, unless it cost less than that had already.
    const session = e.sessionId ?? (e.kind === "node.failed" && (usd ?? 0) >= (total ?? 0) ? latest : undefined)
    latest = e.sessionId ?? latest

    // A crash can report zero, which says nothing about the total.
    if (session === sessionId && usd) total = usd
  }

  return total
}
