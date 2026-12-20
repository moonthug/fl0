import { RETRY_TYPES, RUN_SOURCE, Retry, type Flow, type FlowNode, type HumanOptions, type NodeType, type RetryPolicy } from "@fl0/graph"
import type { NodeLimits, Stamped, RunEvent } from "./events.ts"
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
    this.view = events.reduce<Stamped[]>((view, e) => (e.kind === "run.retried" ? retried(flow, view, e.from) : [...view, e]), [])
  }

  get trigger(): unknown {
    return this.ofKind("run.started")[0]?.trigger
  }

  // None once it was removed, so a retried Run opens it again on its branch; a kept one is taken up as it is.
  get workspace(): Workspace | undefined {
    const last = this.events.filter(e => e.kind === "workspace.opened" || e.kind === "workspace.removed").at(-1)

    return last?.kind === "workspace.opened" ? last.workspace : undefined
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

  traversals(edgeId: string): number {
    return this.ofKind("edge.taken").filter(e => e.edgeId === edgeId).length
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

  // Results with nothing after them: none of the node's edges taken, no failure edge, no finish.
  // The engine always logs one of those next, so its process ended in between and what follows the result is still owed.
  unsettled(): Of<"node.finished" | "node.failed" | "node.timed-out" | "node.answered">[] {
    const last = new Map<string, Stamped>()
    for (const e of this.view) if ("nodeId" in e && e.kind !== "node.log" && e.kind !== "channel.failed") last.set(e.nodeId, e)
    const from = new Map(this.flow.edges.map(e => [e.id, e.from]))
    const settles = (e: Stamped, nodeId: string) => e.kind === "run.finished" || e.kind === "run.failed-over" || (e.kind === "edge.taken" && from.get(e.edgeId) === nodeId)

    return [...last.values()]
      .filter(e => e.kind === "node.finished" || e.kind === "node.failed" || e.kind === "node.timed-out" || e.kind === "node.answered")
      .filter(e => !this.view.some(later => later.seq > e.seq && settles(later, e.nodeId)))
  }

  ready(): FlowNode[] {
    return this.flow.nodes.filter(node => this.isReady(node))
  }

  private isReady(node: FlowNode): boolean {
    const mine = this.view.filter(e => "nodeId" in e && e.nodeId === node.id && e.kind !== "node.log" && e.kind !== "channel.failed")
    const last = mine.at(-1)
    if (last?.kind === "node.waiting") return false
    // One engine drives a run and passes over the nodes it is running itself, so to any other a node still at its start or backoff was cut off: it runs again.
    // Not one from before the run's failure edge, though, which drops pending work.
    if (last?.kind === "node.started" || last?.kind === "node.retrying") return last.seq > (this.failedOver?.seq ?? 0)

    if (node.type === "trigger") return mine.length === 0

    // A stopped run drops the work it had pending, and runs only its fallback path.
    const lastStart = Math.max(mine.filter(e => e.kind === "node.started").at(-1)?.seq ?? 0, this.failedOver?.seq ?? 0)
    const incoming = this.flow.edges.filter(e => e.to === node.id)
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

  // Where the Run stopped, for a retry to carry on from: the Node whose failure ended it, else the one that was next when its
  // budget ran out, else the last one that started, as for a Run that got stuck.
  stoppedAt(): string | undefined {
    const stop = this.ofKind("run.failed-over")[0] ?? this.ofKind("run.finished").at(-1)
    if (!stop) return undefined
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
    return keptBy(this.flow, this.view, from).size
  }

  private ofKind<K extends RunEvent["kind"]>(kind: K, events: Stamped[] = this.view): Of<K>[] {
    return events.filter((e): e is Of<K> => e.kind === kind)
  }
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

// Where a Node's last pass began: its last start, or the first of the attempts that led up to it.
function passStart(view: Stamped[], nodeId: string): number | undefined {
  const mine = view.filter(e => "nodeId" in e && e.nodeId === nodeId && e.kind !== "node.log" && e.kind !== "channel.failed")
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
function setAside(flow: Flow, view: Stamped[], from: string): (e: Stamped) => boolean {
  // A `from` that never ran, as the Node next when the budget ran out, cuts at the stop, so the failure path after it goes too.
  const stop = view.find(e => e.kind === "run.failed-over") ?? view.findLast(e => e.kind === "run.finished")
  const cut = passStart(view, from) ?? stop?.seq ?? Infinity
  const last = new Map<string, Stamped>()
  for (const e of view) if ("nodeId" in e && e.kind !== "node.log" && e.kind !== "channel.failed") last.set(e.nodeId, e)
  const unfinished = new Map(
    [...last.values()]
      .filter(e => e.kind === "node.started" || e.kind === "node.retrying" || e.kind === "node.failed" || e.kind === "node.waiting")
      .map(e => (e as Stamped & { nodeId: string }).nodeId)
      .filter(id => flow.nodes.find(n => n.id === id)?.type !== "trigger")
      .map(id => [id, passStart(view, id) ?? Infinity]),
  )
  const source = new Map(flow.edges.map(e => [e.id, e.from]))
  const ofNode = (nodeId: string, seq: number) => seq >= cut || seq >= (unfinished.get(nodeId) ?? Infinity)

  return e => {
    if ("nodeId" in e) return ofNode(e.nodeId, e.seq)
    if (e.kind !== "edge.taken") return false
    const out = source.get(e.edgeId)

    return out === RUN_SOURCE || (out !== undefined ? ofNode(out, e.seq) : e.seq >= cut)
  }
}

// The Nodes a retry from `from` keeps: those that finished and lose nothing to it.
function keptBy(flow: Flow, view: Stamped[], from: string): Set<string> {
  const dropped = setAside(flow, view, from)
  const touched = new Set(view.flatMap(e => ("nodeId" in e && dropped(e) ? [e.nodeId] : [])))

  return new Set(view.flatMap(e => (e.kind === "node.finished" && !touched.has(e.nodeId) ? [e.nodeId] : [])))
}

// The view after a run.retried: the Run is going again, its failure edge can be taken again, and what was set aside is as if never run,
// edges taken out of it too. Traversals before `from`'s last pass stand.
function retried(flow: Flow, view: Stamped[], from: string): Stamped[] {
  const dropped = setAside(flow, view, from)

  return view.filter(e => e.kind !== "run.finished" && e.kind !== "run.failed-over" && e.kind !== "run.waiting" && !dropped(e))
}

// The run.finished that ends the Run as its log stands: one before the last run.retried ended it only until then (ADR 0015).
export function endOf(events: Stamped[]): Of<"run.finished"> | undefined {
  const retried = events.findLast(e => e.kind === "run.retried")?.seq ?? 0

  return events.findLast((e): e is Of<"run.finished"> => e.kind === "run.finished" && e.seq > retried)
}

const defined = (limits: NodeLimits | undefined): NodeLimits => Object.fromEntries(Object.entries(limits ?? {}).filter(([, v]) => v !== undefined))
