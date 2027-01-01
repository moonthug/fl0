import { RUN_SOURCE, type Flow } from "./schema.ts"

// The parts of a Run's event the retry cut reads, so the engine and the canvas cut a log the same way.
export type CutEvent = { kind: string; seq: number; nodeId?: string; edgeId?: string; from?: string }

const ofANode = (e: CutEvent): e is CutEvent & { nodeId: string } => typeof e.nodeId === "string" && e.kind !== "node.log" && e.kind !== "channel.failed"

// Where a Node's last pass began: its last start, or the first of the attempts that led up to it.
function passStart(view: CutEvent[], nodeId: string): number | undefined {
  const mine = view.filter(e => ofANode(e) && e.nodeId === nodeId)
  let start: number | undefined
  for (let i = mine.length - 1; i >= 0; i--) {
    if (mine[i]!.kind !== "node.started") continue
    start = mine[i]!.seq
    if (mine[i - 1]?.kind !== "node.retrying") break
  }

  return start
}

// What a retry from `from` sets aside, by seq: everything from the start of `from`'s last pass (or the stop, if it never ran) on, so a loop's earlier passes stand,
// and the last pass of any Node left unfinished, as a sibling stopped beside a failure.
function setAside(flow: Flow, view: CutEvent[], from: string): (e: CutEvent) => boolean {
  // A `from` that never ran, as the Node next when the budget ran out, cuts at the stop, so the failure path after it goes too.
  const stop = view.find(e => e.kind === "run.failed-over") ?? view.findLast(e => e.kind === "run.finished")
  const cut = passStart(view, from) ?? stop?.seq ?? Infinity
  const last = new Map<string, CutEvent>()
  for (const e of view) if (ofANode(e)) last.set(e.nodeId, e)
  const unfinished = new Map(
    [...last.values()]
      .filter(e => e.kind === "node.started" || e.kind === "node.retrying" || e.kind === "node.failed" || e.kind === "node.waiting")
      .map(e => e.nodeId as string)
      .filter(id => flow.nodes.find(n => n.id === id)?.type !== "trigger")
      .map(id => [id, passStart(view, id) ?? Infinity]),
  )
  const source = new Map(flow.edges.map(e => [e.id, e.from.node]))
  const ofNode = (nodeId: string, seq: number) => seq >= cut || seq >= (unfinished.get(nodeId) ?? Infinity)

  return e => {
    if (typeof e.nodeId === "string") return ofNode(e.nodeId, e.seq)
    if (e.kind !== "edge.taken") return false
    const out = source.get(e.edgeId ?? "")

    return out === RUN_SOURCE || (out !== undefined ? ofNode(out, e.seq) : e.seq >= cut)
  }
}

// The Nodes a retry from `from` keeps: those that finished and lose nothing to it.
export function keptOnRetry(flow: Flow, view: CutEvent[], from: string): Set<string> {
  const dropped = setAside(flow, view, from)
  const touched = new Set(view.flatMap(e => (typeof e.nodeId === "string" && dropped(e) ? [e.nodeId] : [])))

  return new Set(view.flatMap(e => (e.kind === "node.finished" && typeof e.nodeId === "string" && !touched.has(e.nodeId) ? [e.nodeId] : [])))
}

// The view after a run.retried: the Run is going again, its failure edge can be taken again, and what was set aside is as if never run,
// edges taken out of it too. Edges taken before `from`'s last pass stay in it, though the engine counts traversals from 0 again.
export function cutOnRetry<E extends CutEvent>(flow: Flow, view: E[], from: string): E[] {
  const dropped = setAside(flow, view, from)

  return view.filter(e => e.kind !== "run.finished" && e.kind !== "run.failed-over" && e.kind !== "run.waiting" && !dropped(e))
}

// A Run's log as it stands after each of its retries.
export function retriedView<E extends CutEvent>(flow: Flow, events: E[]): E[] {
  return events.reduce<E[]>((view, e) => (e.kind === "run.retried" && typeof e.from === "string" ? cutOnRetry(flow, view, e.from) : [...view, e]), [])
}
