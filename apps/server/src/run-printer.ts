import type { Stamped } from "@fl0/engine"
import { resetText } from "./usage-limits.ts"

const started = new Map<string, number>()
// The attempt a retried node is on next, so its timer runs from the first attempt rather than restarting.
const attempts = new Map<string, number>()

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`

// One line per event, for following a run in the terminal.
export function printEvent(e: Stamped) {
  switch (e.kind) {
    case "run.started":
      return console.log(`run ${e.runId} · ${e.flowId} v${e.flowVersion}`)
    case "run.limits": {
      const nodes = Object.entries(e.nodes ?? {}).map(([id, n]) => `${id} ${[n.budgetUsd !== undefined && `budget $${n.budgetUsd}`, n.maxAttempts !== undefined && `${n.maxAttempts} attempts`].filter(Boolean).join(", ")}`)
      const parts = [...(e.budgetUsd !== undefined ? [`run budget $${e.budgetUsd}`] : []), ...nodes]
      return console.log(`  limits by ${e.by}: ${parts.join("; ")}`)
    }
    case "node.started": {
      const attempt = attempts.get(e.nodeId)
      attempts.delete(e.nodeId)
      if (!attempt) started.set(e.nodeId, Date.parse(e.at))
      return console.log(`  ▶ ${e.nodeId}${attempt ? ` (attempt ${attempt})` : ""}`)
    }
    case "node.retrying": {
      attempts.set(e.nodeId, e.until ? e.attempt : e.attempt + 1)
      const cost = e.costUsd ? ` $${e.costUsd.toFixed(2)}` : ""
      if (e.until) return console.log(`  ⏸ ${e.nodeId} [${e.cause}] ${e.reason}${cost}; goes on at ${resetText(e.until)}`)
      return console.log(`  ↻ ${e.nodeId} [${e.cause}] attempt ${e.attempt} failed: ${e.reason}${cost}; retrying in ${e.delaySec}s`)
    }
    case "node.finished": {
      const took = seconds(Date.parse(e.at) - (started.get(e.nodeId) ?? Date.parse(e.at)))
      const exit = typeof e.output === "object" && e.output && "exitCode" in e.output ? ` exit ${e.output.exitCode}` : ""
      const cost = e.costUsd ? ` $${e.costUsd.toFixed(2)}` : ""
      return console.log(`  ✓ ${e.nodeId}${exit}${cost} ${took}`)
    }
    case "node.failed":
      return console.log(`  ✗ ${e.nodeId}${e.cause ? ` [${e.cause}]` : ""}: ${e.reason}`)
    case "run.failed-over":
      return console.log(`  ⤳ ${e.status} [${e.cause}]: ${e.reason}; taking the run's failure edge`)
    // Every line a node logs would drown the run's outline; the canvas shows them.
    case "node.log":
      return
    case "node.waiting":
      return console.log(`  … ${e.nodeId} waiting until ${e.until}${e.question ? `: ${e.question}` : ""}`)
    case "run.waiting":
      return console.log(`  … waiting on ${e.nodeIds.join(", ")}${e.until ? ` until ${resetText(e.until)}` : ""}`)
    // The Node that goes on says so itself.
    case "run.resumed":
      return
    case "node.answered":
      // A form's answer is an object, so it prints as JSON.
      return console.log(`  ✎ ${e.nodeId} answered${e.channel ? ` on ${e.channel} by ${e.by}` : ""}: ${typeof e.answer === "string" ? e.answer : JSON.stringify(e.answer)}`)
    case "channel.failed":
      return console.log(`  ⚠ ${e.nodeId} can't use ${e.channel}: ${e.reason}`)
    case "node.timed-out":
      return console.log(`  ⏱ ${e.nodeId} timed out: ${e.reason}`)
    case "edge.taken":
      return console.log(`  → ${e.edgeId}${e.traversal > 1 ? ` (${e.traversal})` : ""}`)
    case "workspace.opened": {
      const w = e.workspace
      if (w.type !== "worktree") return
      // fl0 watch replays runs opened before the base was recorded, which have no baseRef or baseCommit.
      const from = w.baseRef && w.baseCommit ? ` from ${w.baseRef} @ ${w.baseCommit.slice(0, 7)}` : ""
      console.log(`  ⎇ ${w.branch} in ${w.path}${from}`)
      if (w.fetchError) console.log(`  ⚠ couldn't fetch ${w.baseRef}, started from the last fetched ${w.baseRef}: ${w.fetchError}`)
      if (w.dropped?.length) console.log(`  ⚠ left out stale copies of protected files the kept worktree had changed: ${w.dropped.join(", ")}${w.droppedRef ? `; they are kept as ${w.droppedRef}` : ""}`)
      return
    }
    case "workspace.removed":
      return console.log(`  ⎇ removed ${e.path}`)
    case "workspace.kept":
      return console.log(`  ⎇ kept: ${e.reason}`)
    case "run.finished":
      return console.log(`${e.status}${e.overspentUsd ? `, over budget by $${e.overspentUsd.toFixed(2)}` : ""}${e.reason ? `: ${e.reason}` : ""}`)
  }
}
