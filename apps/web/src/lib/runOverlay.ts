import type { Edge } from "@xyflow/react"
import type { NodeStatus, RunEventView, SlotHolderView } from "./runLog.ts"
import { RUN_SOURCE, retriedView, type Flow } from "@fl0/graph"
import { TAKEN_ARROW, type CanvasNode } from "./toFlow.ts"

// A wait nobody answered ends in node.timed-out and nothing else, so the overlay needs a status of its own for it.
// A Node still open when the Run ended gets no Event of its own either, so run.finished marks it stopped.
// One whose provider's usage ran out is paused until the reset, when it goes on by itself.
// A Node ready to run but waiting for one of the folder's agent slots is queued, which neither runs it nor waits on a person.
export type RunNodeStatus = NodeStatus | { kind: "timed-out"; reason: string } | { kind: "stopped" } | { kind: "queued"; holders: SlotHolderView[] } | { kind: "paused"; until: string; reason: string }

// A Node's place in the live Run: its latest status, and how many times a loop has sent the Run through it; retries are not passes.
export type NodeRunState = { status: RunNodeStatus; passes: number; progress?: SubflowProgress }

// A subflow Node with `each`, as its child Runs go: how many of `total` have ended, how many failed, and each child's Run.
export type SubflowChild = { index: number; runId: string; status: "running" | "succeeded" | "failed" | "stopped" }
export type SubflowProgress = { done: number; total: number; failed: number; children: SubflowChild[] }

// Such as `7/10 · 2 failed`; the failures are left out while there are none.
export const progressText = ({ done, total, failed }: SubflowProgress) => `${done}/${total}${failed ? ` · ${failed} failed` : ""}`

// The progress with one child's latest status in it, kept in item order.
export function withChild(progress: SubflowProgress | undefined, total: number, child: SubflowChild): SubflowProgress {
  const children = [...(progress?.children ?? []).filter(c => c.index !== child.index), child].sort((a, b) => a.index - b.index)

  return { total, children, done: children.filter(c => c.status !== "running").length, failed: children.filter(c => c.status === "failed").length }
}

// One node.started each, so the run panel shows every pass and every retried attempt.
export type RunStep = { nodeId: string; status: RunNodeStatus }

export type RunOverlay = {
  runId: string
  nodes: Record<string, NodeRunState>
  // Each taken Edge's latest traversal count.
  edges: Record<string, number>
  steps: RunStep[]
  costUsd: number
  // "running", "waiting" or the status run.finished gave.
  status: string
  // Set while what it waits for is a time, not a person.
  pausedUntil?: string
  startedAt?: string
  finishedAt?: string
  // Nodes whose next node.started is a retry of the same pass.
  retrying: string[]
}

export const emptyOverlay = (runId: string): RunOverlay => ({ runId, nodes: {}, edges: {}, steps: [], costUsd: 0, status: "running", retrying: [] })

export const isLive = (o: RunOverlay) => o.status === "running" || o.status === "waiting"

type Of<K extends string> = Extract<RunEventView, { kind: K }>

// Folds one Event into a new overlay, so React sees every change.
export function applyEvent(o: RunOverlay, e: RunEventView): RunOverlay {
  // Only run.waiting makes the Run wait; a Node that starts, is answered or times out sets it going again.
  const resume = (next: RunOverlay): RunOverlay => ({ ...next, status: o.status === "waiting" ? "running" : next.status, pausedUntil: undefined })
  const setNode = (nodeId: string, status: RunNodeStatus, started = false): RunOverlay => {
    const retry = started && o.retrying.includes(nodeId)
    const passes = (o.nodes[nodeId]?.passes ?? 0) + (started && !retry ? 1 : 0)
    const steps = started ? [...o.steps, { nodeId, status }] : updateLastStep(o.steps, nodeId, status)
    const retrying = retry ? o.retrying.filter(id => id !== nodeId) : o.retrying

    // A new start runs the children again, so its count starts over.
    const progress = started ? undefined : o.nodes[nodeId]?.progress

    return { ...o, nodes: { ...o.nodes, [nodeId]: { status, passes, ...(progress && { progress }) } }, steps, retrying }
  }
  const cost = (n: number | undefined) => (n ? o.costUsd + n : o.costUsd)

  switch (e.kind) {
    case "run.started":
      return { ...o, startedAt: e.at }
    case "run.waiting":
      return { ...o, status: "waiting", pausedUntil: (e as Of<"run.waiting">).until }
    case "run.resumed":
      return resume(o)
    case "run.finished":
      return { ...settle(o), status: (e as Of<"run.finished">).status, pausedUntil: undefined, finishedAt: e.at }
    // The same Run reopened (ADR 0015): it is going again, and the Nodes it runs again show their new steps as they start.
    case "run.retried":
      return { ...o, status: "running", finishedAt: undefined }
    case "edge.taken": {
      const { edgeId, traversal } = e as Of<"edge.taken">
      return { ...o, edges: { ...o.edges, [edgeId]: traversal } }
    }
    case "node.started":
      return resume(setNode(e.nodeId!, { kind: "running" }, true))
    case "node.answered":
      return resume(setNode(e.nodeId!, { kind: "running" }))
    case "node.queued": {
      // Not a step yet: node.started makes it one, so the queue adds no line to the Run's steps.
      const holders = (e as Of<"node.queued">).holders
      return { ...o, nodes: { ...o.nodes, [e.nodeId!]: { status: { kind: "queued", holders }, passes: o.nodes[e.nodeId!]?.passes ?? 0 } } }
    }
    case "node.log": {
      const { nodeId, entry } = e as Of<"node.log">
      const at = o.nodes[nodeId]
      if (entry.kind !== "child" || !at) return o
      const { index, runId, status, total } = entry

      return { ...o, nodes: { ...o.nodes, [nodeId]: { ...at, progress: withChild(at.progress, total, { index, runId, status }) } } }
    }
    case "node.waiting":
      return setNode(e.nodeId!, { kind: "waiting", until: (e as Of<"node.waiting">).until })
    case "node.finished":
      return { ...setNode(e.nodeId!, { kind: "finished" }), costUsd: cost((e as Of<"node.finished">).costUsd) }
    case "node.failed": {
      const { reason, costUsd } = e as Of<"node.failed">
      return { ...setNode(e.nodeId!, { kind: "failed", reason }), costUsd: cost(costUsd) }
    }
    case "node.timed-out":
      return resume(setNode(e.nodeId!, { kind: "timed-out", reason: (e as Of<"node.timed-out">).reason }))
    // The attempt failed and closes its step; the Node itself stays running until the retry starts.
    case "node.retrying": {
      const { nodeId, reason, costUsd, until } = e as Of<"node.retrying">
      const steps = updateLastStep(o.steps, nodeId, { kind: "failed", reason })
      const passes = o.nodes[nodeId]?.passes ?? 1

      return { ...o, steps, nodes: { ...o.nodes, [nodeId]: { status: until ? { kind: "paused", until, reason } : { kind: "running" }, passes } }, retrying: [...o.retrying, nodeId], costUsd: cost(costUsd) }
    }
    default:
      return o
  }
}

export const overlayOf = (runId: string, events: RunEventView[]) => events.reduce(applyEvent, emptyOverlay(runId))

// After a retry, what it set aside shows as never run, cut as the engine cuts it; `streamed` is the log folded whole,
// whose spend, times and status stand. A Run never retried is `streamed` itself, so nothing is folded again.
export function overlayAfterRetries(streamed: RunOverlay, events: RunEventView[], flow: Flow): RunOverlay {
  if (!events.some(e => e.kind === "run.retried")) return streamed
  const { nodes, edges, steps, retrying } = overlayOf(streamed.runId, retriedView(flow, events))

  return { ...streamed, nodes, edges, steps, retrying }
}

// To finishedAt, or to now while the Run is live.
export function runDurationMs(o: RunOverlay, now: number): number {
  if (!o.startedAt) return 0
  const end = o.finishedAt ? Date.parse(o.finishedAt) : now

  return Math.max(0, end - Date.parse(o.startedAt))
}

// A copy of the canvas with the Run on it; the draft Flow is never touched, so saving ignores the overlay.
export function withRun<V extends { nodes: CanvasNode[]; edges: Edge[] }>(view: V, o: RunOverlay | undefined): V {
  if (!o) return view

  // A step Node the Run never reached is dimmed with its Edges, so a design-time outcome doesn't read like a result.
  const untouched = new Set(view.nodes.filter(n => n.type === "step" && !o.nodes[n.id]).map(n => n.id))
  const withClass = (className: string | undefined, add: string) => [className, add].filter(Boolean).join(" ")

  return {
    ...view,
    nodes: view.nodes.map(n => {
      if (n.type !== "step") return n
      if (untouched.has(n.id)) return { ...n, className: withClass(n.className, "run-untouched"), data: { ...n.data, untouched: true } }
      return { ...n, data: { ...n.data, run: o.nodes[n.id] } }
    }),
    edges: view.edges.map(e => {
      const count = o.edges[e.id]
      const dim = untouched.has(e.source) || untouched.has(e.target)
      // An untaken failure Edge's line is noise on a Run; its marker stays, to show the Flow has a failure path.
      if (!count) return e.source === RUN_SOURCE ? { ...e, hidden: true } : { ...e, data: { ...e.data, still: true }, ...(dim && { className: withClass(e.className, "run-untouched") }) }
      // Once is the happy path, so only a loop's count is worth reading.
      const label = count > 1 ? [e.label, `×${count}`].filter(Boolean).join(" · ") : e.label
      const className = withClass(withClass(e.className, "edge-taken"), dim ? "run-untouched" : "")

      // Only a taken edge's dots move, so what moves on a Run is where it went.
      return { ...e, label, className, markerEnd: TAKEN_ARROW }
    }),
  }
}

const isOpen = (s: RunNodeStatus) => s.kind === "waiting" || s.kind === "running" || s.kind === "queued" || s.kind === "paused"

// Nothing closes a Node the Run ended on, so it and its open step would say waiting or running for ever.
function settle(o: RunOverlay): RunOverlay {
  const settled = Object.keys(o.nodes).filter(id => isOpen(o.nodes[id]!.status))
  if (!settled.length) return o
  const nodes = { ...o.nodes }
  for (const id of settled) nodes[id] = { ...o.nodes[id]!, status: { kind: "stopped" } }
  // Only a Node's last step can be open, and a retried attempt's is already closed as failed.
  const last = new Set(settled.map(id => o.steps.findLastIndex(s => s.nodeId === id)))
  const steps = o.steps.map((s, i): RunStep => (last.has(i) && isOpen(s.status) ? { nodeId: s.nodeId, status: { kind: "stopped" } } : s))

  return { ...o, nodes, steps }
}

function updateLastStep(steps: RunStep[], nodeId: string, status: RunNodeStatus): RunStep[] {
  const i = steps.findLastIndex(s => s.nodeId === nodeId)
  if (i < 0) return [...steps, { nodeId, status }]

  return steps.map((s, j) => (j === i ? { nodeId, status } : s))
}
