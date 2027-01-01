import type { Stamped } from "@fl0/engine"
import { cutOnRetry, loopsOf, type Flow } from "@fl0/graph"
import { outcomesOf } from "./attempts.ts"
import type { NodeLine } from "./logs.ts"

// One start of a Node, as the Logs show it.
export type AttemptLine = {
  // Its number among the Node's attempts in the Run, as /api/runs/:id/nodes/:nodeId/attempts gives it.
  attempt: number
  startedAt: string
  // Left out while it goes on.
  durationMs?: number
  costUsd: number
  state: NodeLine["state"]
  port?: string
  reason?: string
  // Which time round its loop it was, when the Run went round more than once; outside a loop, which visit to the Node.
  pass?: number
  // How long the engine waited before this retry.
  waitedMs?: number
  // Who retried the Run, on the first start of each Node they had it run again.
  by?: string
}

type Place = { pass: number; by?: string }

// Counts the passes of one loop: a Node of it starting again once it was done is the next pass, a retry is not.
class Loop {
  pass = 1
  private done = new Set<string>()
  private startedIn = new Map<string, number>()

  start(nodeId: string): number {
    if (this.done.has(nodeId)) {
      this.pass++
      this.done.clear()
    }
    this.startedIn.set(nodeId, this.pass)

    return this.pass
  }

  // A Node beside the loop's way back can end after the next pass began; it isn't done in that one.
  finish(nodeId: string): void {
    if (this.startedIn.get(nodeId) === this.pass) this.done.add(nodeId)
  }

  redo(nodeId: string): void {
    this.done.delete(nodeId)
  }
}

const ENDS = new Set<string>(["node.finished", "node.failed", "node.timed-out"])

// Where each start of each Node falls: its pass, and who retried the Run to have it start again.
function placesIn(events: Stamped[], flow: Flow | undefined, loopOf: Map<string, number>) {
  const loops = new Map<string | number, Loop>()
  const places = new Map<string, Place[]>()
  const redoneBy = new Map<string, string>()
  let view: Stamped[] = []

  const loopAt = (nodeId: string) => {
    const key = loopOf.get(nodeId) ?? nodeId
    if (!loops.has(key)) loops.set(key, new Loop())

    return loops.get(key)!
  }

  for (const e of events) {
    if (e.kind === "run.retried") {
      const kept = flow ? cutOnRetry(flow, view, e.from) : view
      const still = new Set(kept)
      for (const was of view) {
        if (was.kind !== "node.started" || still.has(was)) continue
        loopAt(was.nodeId).redo(was.nodeId)
        redoneBy.set(was.nodeId, e.by)
      }
      view = kept
      continue
    }

    view.push(e)
    if (e.kind === "node.started") {
      const by = redoneBy.get(e.nodeId)
      redoneBy.delete(e.nodeId)
      places.set(e.nodeId, [...(places.get(e.nodeId) ?? []), { pass: loopAt(e.nodeId).start(e.nodeId), ...(by && { by }) }])
    } else if (ENDS.has(e.kind) && "nodeId" in e && e.nodeId) loopAt(e.nodeId).finish(e.nodeId)
  }

  return { places, passesOf: (nodeId: string) => loopAt(nodeId).pass }
}

// Gives each Node line every attempt with its own times, and the loop it is in, so a later pass or retry never hides an earlier one.
export function withAttempts(lines: NodeLine[], events: Stamped[], flow: Flow | undefined, mask: (text: string) => string): NodeLine[] {
  const quiet = events.filter(e => e.kind !== "node.log")
  const loopOf = new Map((flow ? loopsOf(flow) : []).flatMap((nodes, i) => nodes.map(id => [id, i] as const)))
  const { places, passesOf } = placesIn(quiet, flow, loopOf)

  return lines.map(line => {
    const passes = passesOf(line.nodeId)
    const loop = loopOf.get(line.nodeId)
    const outcomes = outcomesOf(quiet, line.nodeId)

    const attemptLines = outcomes.map(({ attempt, startedAt, endedAt, outcome }, i): AttemptLine => {
      const { pass, by } = places.get(line.nodeId)![i]!
      const before = outcomes[i - 1]
      // The engine records an End that fails the Run as finished, with its reason in the output.
      const end = line.type === "end" ? (outcome.output as { outcome?: string; reason?: unknown } | undefined) : undefined
      const failed = outcome.kind === "failed" || outcome.kind === "retrying" || end?.outcome === "failed"
      const port = outcome.kind === "finished" && line.type !== "end" ? outcome.port ?? "out" : undefined
      const reason = end?.outcome === "failed" ? String(end.reason ?? "") : outcome.reason

      return {
        attempt, startedAt, costUsd: outcome.costUsd ?? 0,
        state: failed ? "failed" : (outcome.kind as NodeLine["state"]),
        ...(endedAt && { durationMs: Date.parse(endedAt) - Date.parse(startedAt) }),
        ...(port && { port }),
        ...(reason && { reason: mask(reason) }),
        ...(passes > 1 && { pass }),
        ...(before?.outcome.kind === "retrying" && before.endedAt && { waitedMs: Date.parse(startedAt) - Date.parse(before.endedAt) }),
        ...(by && { by }),
      }
    })

    return { ...line, attemptLines, ...(loop !== undefined && passes > 1 && { loop }) }
  })
}
