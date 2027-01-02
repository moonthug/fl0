import { RETRY_TYPES, Retry, cutOnRetry, keptOnRetry, type Flow, type FlowEdge, type FlowNode, type HumanOptions, type NodeType, type RetryPolicy } from "@fl0/graph"
import type { NodeLimits, RunEvent, RunParent, Stamped } from "./events.ts"
import type { Ask, TemplateData } from "./executor.ts"
import type { Workspace } from "./workspaces.ts"

type Of<K extends RunEvent["kind"]> = Stamped<Extract<RunEvent, { kind: K }>>

// A run's state, folded from its events. Rebuilt after every step, so a restart resumes the same way.
// `events` is the whole log; `view` is the log with each run.retried applied, which decides what runs next (ADR 0015).
export class RunState {
  private readonly view: Stamped[]

  constructor(
    readonly flow: Flow,
    readonly runId: string,
    readonly events: Stamped[],
  ) {
    this.view = events.reduce<Stamped[]>((view, e) => (e.kind === "run.retried" ? cutOnRetry(flow, view, e.from) : [...view, e]), [])
  }

  // A stacked Run's trigger gains `stack` once its worktree opens, as the blocker's head is only known then.
  get trigger(): unknown {
    const trigger = this.ofKind("run.started")[0]?.trigger
    const stack = this.events.filter(e => e.kind === "workspace.opened").at(-1)?.stack

    return stack && trigger && typeof trigger === "object" ? { ...trigger, stack } : trigger
  }

  // None once it was removed, so a retried Run opens it again on its branch; a kept one is taken up as it is.
  get workspace(): Workspace | undefined {
    return workspaceOf(this.events)
  }

  // Taken from its parent Run, so this Run never closes it.
  get workspaceInherited(): boolean {
    return this.events.filter(e => e.kind === "workspace.opened").at(-1)?.inherited === true
  }

  // The graph the Run started on, by hash (ADR 0018); none on Runs from before it.
  get flowHash(): string | undefined {
    return this.ofKind("run.started")[0]?.flowHash
  }

  // This Run's own say only; Engine also asks its parents, so a child Run follows --no-cache too.
  get noCache(): boolean {
    return noCacheIn(this.events)
  }

  get parent(): RunParent | undefined {
    return this.ofKind("run.started")[0]?.parent
  }

  get finished(): boolean {
    return this.ofKind("run.finished").length > 0
  }

  get spentUsd(): number {
    // Every attempt paid for counts, those a retry set aside too.
    const finished = this.ofKind("node.finished", this.events).reduce((sum, e) => sum + e.costUsd, 0)

    const failed = [...this.ofKind("node.failed", this.events), ...this.ofKind("node.retrying", this.events)].reduce((sum, e) => sum + (e.costUsd ?? 0), 0)

    return finished + failed
  }

  // The Run budget in force: the Flow's, unless a run.limits event set another.
  get budgetUsd(): number {
    return this.ofKind("run.limits").reduce((usd, e) => e.budgetUsd ?? usd, this.flow.policy.budgetUsd)
  }

  // reserveUsd stays as the Flow has it, so an unset one is 10% of the budget in force.
  get policyInForce(): Flow["policy"] {
    return { ...this.flow.policy, budgetUsd: this.budgetUsd }
  }

  nodeBudgetUsd(node: FlowNode): number | undefined {
    return this.overridden(node.id).budgetUsd ?? (node.type === "agent" ? node.budgetUsd : undefined)
  }

  maxAttemptsOf(node: FlowNode): number | undefined {
    return this.overridden(node.id).maxAttempts ?? ("retry" in node ? node.retry?.maxAttempts : undefined)
  }

  // A copy of the Node with its limits in force, for its executor to read as it would the Flow's.
  nodeInForce(node: FlowNode): FlowNode {
    const { budgetUsd, maxAttempts } = this.overridden(node.id)
    const copy = { ...node } as FlowNode & { budgetUsd?: number; retry?: RetryPolicy }
    if (budgetUsd !== undefined && node.type === "agent") copy.budgetUsd = budgetUsd
    if (maxAttempts !== undefined && RETRY_TYPES.includes(node.type)) copy.retry = copy.retry ? { ...copy.retry, maxAttempts } : madeUpRetry(node.type, maxAttempts)

    return copy
  }

  private overridden(nodeId: string): NodeLimits {
    return this.ofKind("run.limits").reduce<NodeLimits>((set, e) => ({ ...set, ...defined(e.nodes?.[nodeId]) }), {})
  }

  // Set once the run has taken its failure edge from "run", which it does at most once.
  get failedOver(): Of<"run.failed-over"> | undefined {
    return this.ofKind("run.failed-over")[0]
  }

  data(): TemplateData {
    const nodes: TemplateData["nodes"] = {}
    for (const e of this.view) {
      if (e.kind === "node.finished") nodes[e.nodeId] = { output: e.output }
      if (e.kind === "node.failed") nodes[e.nodeId] = { output: { reason: e.reason, kind: e.cause } }
      if (e.kind === "node.timed-out") nodes[e.nodeId] = { output: { reason: e.reason, kind: "timeout" } }
    }

    const branch = this.workspace?.type === "worktree" ? this.workspace.branch : undefined
    const over = this.failedOver
    const failure = over && { reason: over.reason, kind: over.cause }

    // Every edge, taken or not, so a `when` can compare a loop's count before the loop has run.
    const edges = Object.fromEntries(this.flow.edges.map(e => [e.id, { traversals: this.traversals(e.id) }]))

    return { run: { id: this.runId, branch, workspace: this.workspace?.path, ...(failure && { failure }) }, trigger: this.trigger, nodes, edges }
  }

  // The failed Ends the run has reached, in the order it reached them.
  failedEnds(): { nodeId: string; reason?: string }[] {
    const ends = new Set(this.flow.nodes.filter(n => n.type === "end").map(n => n.id))

    return this.ofKind("node.finished").flatMap(e => {
      const output = e.output as { outcome?: unknown; reason?: unknown } | null
      if (!ends.has(e.nodeId) || output?.outcome !== "failed") return []

      return [{ nodeId: e.nodeId, reason: typeof output.reason === "string" ? output.reason : undefined }]
    })
  }

  sessionOf(nodeId: string): string | undefined {
    return this.ofKind("node.finished").filter(e => e.nodeId === nodeId).at(-1)?.sessionId
  }

  // Counted from the last retry, so a loop that ran out of its maxTraversals gets its full rounds again (ADR 0015).
  traversals(edgeId: string): number {
    const retried = lastRetry(this.events)

    return this.ofKind("edge.taken").filter(e => e.edgeId === edgeId && e.seq > retried).length
  }

  // Nodes waiting for an answer: those whose last event is node.waiting, in a run not yet finished.
  // Taking the run's failure edge drops pending work, so a wait from before it no longer counts.
  waiting(): { nodeId: string; until: string; question?: string; options?: HumanOptions; asks: Ask[] }[] {
    if (this.finished) return []
    const last = new Map<string, Stamped>()
    for (const e of this.view) if ("nodeId" in e && e.kind !== "node.log" && e.kind !== "channel.failed") last.set(e.nodeId, e)
    const since = this.failedOver?.seq ?? 0

    return [...last.values()].flatMap(e => (e.kind === "node.waiting" && e.seq > since ? [{ nodeId: e.nodeId, until: e.until, question: e.question, ...(e.options && { options: e.options }), asks: e.asks ?? [{ channel: "ui", ref: {} }] }] : []))
  }

  // An End a waiting Node leads to, reached since the last retry: the Run went past that Node. Read from the graph, so a side branch's End never counts, whichever branch is faster.
  endReached(): string | undefined {
    const ahead = new Set(this.waiting().flatMap(w => [...downstreamOf(this.flow, w.nodeId)]))
    const retried = lastRetry(this.events)

    return this.ofKind("node.finished").find(e => e.seq > retried && ahead.has(e.nodeId) && this.flow.nodes.find(n => n.id === e.nodeId)?.type === "end")?.nodeId
  }

  // The seq of the node.waiting the Node is waiting on now, so an answer can be bound to the wait it was given for.
  waitOf(nodeId: string): number | undefined {
    if (!this.waiting().some(w => w.nodeId === nodeId)) return undefined

    return this.ofKind("node.waiting").findLast(e => e.nodeId === nodeId)?.seq
  }

  // Results with nothing after them: none of the node's edges taken, no failure edge, no finish.
  // The engine always logs one of those next, so its process ended in between and what follows the result is still owed.
  unsettled(): Of<"node.finished" | "node.failed" | "node.timed-out" | "node.answered">[] {
    const last = new Map<string, Stamped>()
    for (const e of this.view) if ("nodeId" in e && e.kind !== "node.log" && e.kind !== "channel.failed") last.set(e.nodeId, e)
    const from = new Map(this.flow.edges.map(e => [e.id, e.from.node]))
    const settles = (e: Stamped, nodeId: string) => e.kind === "run.finished" || e.kind === "run.failed-over" || (e.kind === "edge.taken" && from.get(e.edgeId) === nodeId)

    // Only a Node's last event can be owed, so an answer its Node finished with, or moved past to a new visit, never is.
    return [...last.values()]
      .filter(e => e.kind === "node.finished" || e.kind === "node.failed" || e.kind === "node.timed-out" || e.kind === "node.answered")
      .filter(e => !this.view.some(later => later.seq > e.seq && settles(later, e.nodeId)))
  }

  ready(): FlowNode[] {
    return this.flow.nodes.filter(node => this.isReady(node))
  }

  // The wait for a usage limit's reset a Node is in, or owes before it runs again; one from before the run's failure edge was dropped with its work.
  pausedOn(nodeId: string): (Of<"node.retrying"> & { until: string }) | undefined {
    const last = this.view.findLast(e => "nodeId" in e && e.nodeId === nodeId && e.kind !== "node.log" && e.kind !== "channel.failed" && e.kind !== "node.queued")
    if (last?.kind !== "node.retrying" || last.until === undefined || last.seq <= (this.failedOver?.seq ?? 0)) return undefined

    return { ...last, until: last.until }
  }

  private isReady(node: FlowNode): boolean {
    const mine = this.view.filter(e => "nodeId" in e && e.nodeId === node.id && e.kind !== "node.log" && e.kind !== "channel.failed")
    const last = mine.at(-1)
    if (last?.kind === "node.waiting") return false
    // Its wait was over and it was queued for a slot when its engine went: node.queued alone wouldn't read as ready.
    if (this.pausedOn(node.id)) return true
    // One engine drives a run and passes over the nodes it is running itself, so to any other a node still at its start or backoff was cut off: it runs again.
    // Not one from before the run's failure edge, though, which drops pending work.
    if (last?.kind === "node.started" || last?.kind === "node.retrying") return last.seq > (this.failedOver?.seq ?? 0)

    if (node.type === "trigger") return mine.length === 0

    // A stopped run drops the work it had pending, and runs only its fallback path.
    const lastStart = Math.max(mine.filter(e => e.kind === "node.started").at(-1)?.seq ?? 0, this.failedOver?.seq ?? 0)
    const incoming = this.flow.edges.filter(e => e.to.node === node.id)
    const pending = new Set(
      this.ofKind("edge.taken")
        .filter(e => e.seq > lastStart && incoming.some(edge => edge.id === e.edgeId))
        .map(e => e.edgeId),
    )

    return node.join === "all" ? incoming.every(e => pending.has(e.id)) : pending.size > 0
  }

  // The Nodes that have started in this Run, before any retry too, as `--from` may name.
  startedNodes(): Set<string> {
    return new Set(this.ofKind("node.started", this.events).map(e => e.nodeId))
  }

  // The Edge that needed taking beyond its maxTraversals and so stopped the Run, if one did.
  limitEdge(): FlowEdge | undefined {
    const stop = this.stop()
    // Only a stuck Run stopped there; a Node's own failure could quote the same words.
    if (stop?.status !== "stuck") return undefined
    const reasons = stop.reason?.split("; ") ?? []

    return this.flow.edges.find(e => reasons.includes(limitReason(e)))
  }

  // The loop Edge that ran out, with the Run going on from its Decision to a failed End, without a Node failing, its budget running out, or another Decision choosing that End.
  spentEdge(): FlowEdge | undefined {
    const stop = this.stop()
    if (stop?.kind !== "run.finished" || stop.status !== "failed") return undefined
    const retried = lastRetry(this.events)
    // Newest first, until one led to the failed End: a later loop on another branch may have run out and ended well.
    const spent = this.ofKind("edge.spent").filter(e => e.seq > retried && e.seq < stop.seq).reverse()
    for (const e of spent) {
      const edge = this.ledToFailure(e, stop.seq)
      if (edge) return edge
    }

    return undefined
  }

  // The spent Edge, when the way its Decision went on reached a failed End with no Node failing and no other Decision choosing it.
  private ledToFailure(spent: Of<"edge.spent">, stopSeq: number): FlowEdge | undefined {
    const between = this.events.filter(e => e.seq > spent.seq && e.seq < stopSeq)
    if (between.some(e => e.kind === "node.failed" || e.kind === "node.timed-out")) return undefined
    const edge = this.flow.edges.find(e => e.id === spent.edgeId)
    if (!edge) return undefined
    // The Nodes the Decision's way on reached, Edge by Edge; a failed End on another branch isn't this loop's doing.
    const reached = new Set([edge.from.node])
    for (const e of between) {
      const taken = e.kind === "edge.taken" ? this.flow.edges.find(f => f.id === e.edgeId) : undefined
      if (taken && reached.has(taken.from.node)) reached.add(taken.to.node)
    }
    const node = (id: string) => this.flow.nodes.find(n => n.id === id)
    const failedEnd = [...reached].some(id => { const n = node(id); return n?.type === "end" && n.outcome === "failed" })
    // A later Decision that had another way to go chose the failure itself; one with a single way out, as a summary, only passes it on.
    const ways = (id: string) => new Set(this.flow.edges.filter(f => f.from.node === id && f.on !== "failure").map(f => f.from.port)).size
    const chose = between.some(e => e.kind === "node.finished" && e.nodeId !== edge.from.node && node(e.nodeId)?.type === "decision" && reached.has(e.nodeId) && ways(e.nodeId) > 1)

    return failedEnd && !chose ? edge : undefined
  }

  // Where the Run stopped, for a retry to carry on from: where an Edge at its limit led, else the Node whose failure ended it,
  // else the one that was next when its budget ran out, else the last one that started, as for a Run that got stuck.
  stoppedAt(): string | undefined {
    const stop = this.stop()
    if (!stop) return undefined
    const limitEdge = this.limitEdge()
    if (limitEdge) return limitEdge.to.node
    const spentEdge = this.spentEdge()
    if (spentEdge) return spentEdge.from.node
    const before = new RunState(this.flow, this.runId, this.view.filter(e => e.seq < stop.seq))
    const failures = before.view.filter(e => e.kind === "node.failed" || e.kind === "node.timed-out") as Of<"node.failed" | "node.timed-out">[]
    // Siblings stopped beside a failing Node fail too, after it; the reason names the one that ended the Run.
    const named = failures.findLast(e => stop.reason?.startsWith(`${e.nodeId}: `))
    if (named) return named.nodeId
    const next = before.ready().find(n => n.type !== "trigger")
    if (next) return next.id

    return failures.at(-1)?.nodeId ?? before.ofKind("node.started").at(-1)?.nodeId
  }

  // The Nodes a retry from `from` keeps: those that finished and aren't run again.
  keptCount(from: string): number {
    return keptOnRetry(this.flow, this.view, from).size
  }

  // What stopped the Run: its failure edge comes before the run.finished that closes the failure path.
  private stop(): Of<"run.failed-over"> | Of<"run.finished"> | undefined {
    return this.ofKind("run.failed-over")[0] ?? this.ofKind("run.finished").at(-1)
  }

  private ofKind<K extends RunEvent["kind"]>(kind: K, events: Stamped[] = this.view): Of<K>[] {
    return events.filter((e): e is Of<K> => e.kind === kind)
  }
}

// Every Node some path of Edges leads to from `from`, whatever their ports.
function downstreamOf(flow: Flow, from: string): Set<string> {
  const seen = new Set<string>()
  const next = [from]
  while (next.length) {
    const at = next.shift()
    for (const e of flow.edges) {
      if (e.from.node !== at || seen.has(e.to.node)) continue
      seen.add(e.to.node)
      next.push(e.to.node)
    }
  }

  return seen
}

// The kind a failure gets when its executor didn't name one, as when it threw.
export function failureKindOf(type: NodeType): string {
  if (type === "script" || type === "gate") return "script"

  return type === "store" ? "adapter" : type
}

// For attempts given to a Node with no retry policy: the default causes would skip a script's or gate's own failures, so those are added.
function madeUpRetry(type: NodeType, maxAttempts: number): RetryPolicy {
  const policy = Retry.parse({ maxAttempts })

  return { ...policy, on: [...new Set([...policy.on, failureKindOf(type)])] }
}

// The latest start or retry decides, so a retry without --no-cache lets the Run reuse results again.
export function noCacheIn(events: readonly Stamped[]): boolean {
  const last = events.findLast(e => e.kind === "run.started" || e.kind === "run.retried")

  return (last?.kind === "run.started" || last?.kind === "run.retried") && last.noCache === true
}

// The run.finished that ends the Run as its log stands: one before the last run.retried ended it only until then (ADR 0015).
export function endOf(events: Stamped[]): Of<"run.finished"> | undefined {
  const retried = lastRetry(events)

  return events.findLast((e): e is Of<"run.finished"> => e.kind === "run.finished" && e.seq > retried)
}

const lastRetry = (events: Stamped[]): number => events.findLast(e => e.kind === "run.retried")?.seq ?? 0

// How the engine words an Edge at its limit in the Run's reason, which limitEdge() reads back.
export const limitReason = (edge: FlowEdge): string => `${edge.id} reached its limit of ${edge.maxTraversals}`

const defined = (limits: NodeLimits | undefined): NodeLimits => Object.fromEntries(Object.entries(limits ?? {}).filter(([, v]) => v !== undefined))

// The workspace a Run's events say it has open: none once it was removed.
export function workspaceOf(events: readonly RunEvent[]): Workspace | undefined {
  const last = events.filter(e => e.kind === "workspace.opened" || e.kind === "workspace.removed").at(-1)

  return last?.kind === "workspace.opened" ? last.workspace : undefined
}
