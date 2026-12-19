import { RETRY_TYPES, Retry, type Flow, type FlowNode, type HumanOptions, type NodeType, type RetryPolicy } from "@fl0/graph"
import type { NodeLimits, Stamped, RunEvent } from "./events.ts"
import type { Ask, TemplateData } from "./executor.ts"
import type { Workspace } from "./workspaces.ts"

type Of<K extends RunEvent["kind"]> = Stamped<Extract<RunEvent, { kind: K }>>

// A run's state, folded from its events. Rebuilt after every step, so a restart resumes the same way.
export class RunState {
  constructor(
    readonly flow: Flow,
    readonly runId: string,
    private readonly events: Stamped[],
  ) {}

  get trigger(): unknown {
    return this.ofKind("run.started")[0]?.trigger
  }

  get workspace(): Workspace | undefined {
    return this.ofKind("workspace.opened").at(-1)?.workspace
  }

  get finished(): boolean {
    return this.ofKind("run.finished").length > 0
  }

  get spentUsd(): number {
    const finished = this.ofKind("node.finished").reduce((sum, e) => sum + e.costUsd, 0)

    const failed = [...this.ofKind("node.failed"), ...this.ofKind("node.retrying")].reduce((sum, e) => sum + (e.costUsd ?? 0), 0)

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
    for (const e of this.events) {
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
    for (const e of this.events) if ("nodeId" in e && e.kind !== "node.log" && e.kind !== "channel.failed") last.set(e.nodeId, e)
    const since = this.failedOver?.seq ?? 0

    return [...last.values()].flatMap(e => (e.kind === "node.waiting" && e.seq > since ? [{ nodeId: e.nodeId, until: e.until, question: e.question, ...(e.options && { options: e.options }), asks: e.asks ?? [{ channel: "ui", ref: {} }] }] : []))
  }

  // Results with nothing after them: none of the node's edges taken, no failure edge, no finish.
  // The engine always logs one of those next, so its process ended in between and what follows the result is still owed.
  unsettled(): Of<"node.finished" | "node.failed" | "node.timed-out" | "node.answered">[] {
    const last = new Map<string, Stamped>()
    for (const e of this.events) if ("nodeId" in e && e.kind !== "node.log" && e.kind !== "channel.failed") last.set(e.nodeId, e)
    const from = new Map(this.flow.edges.map(e => [e.id, e.from]))
    const settles = (e: Stamped, nodeId: string) => e.kind === "run.finished" || e.kind === "run.failed-over" || (e.kind === "edge.taken" && from.get(e.edgeId) === nodeId)

    return [...last.values()]
      .filter(e => e.kind === "node.finished" || e.kind === "node.failed" || e.kind === "node.timed-out" || e.kind === "node.answered")
      .filter(e => !this.events.some(later => later.seq > e.seq && settles(later, e.nodeId)))
  }

  ready(): FlowNode[] {
    return this.flow.nodes.filter(node => this.isReady(node))
  }

  private isReady(node: FlowNode): boolean {
    const mine = this.events.filter(e => "nodeId" in e && e.nodeId === node.id && e.kind !== "node.log" && e.kind !== "channel.failed")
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

  private ofKind<K extends RunEvent["kind"]>(kind: K): Of<K>[] {
    return this.events.filter((e): e is Of<K> => e.kind === kind)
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

const defined = (limits: NodeLimits | undefined): NodeLimits => Object.fromEntries(Object.entries(limits ?? {}).filter(([, v]) => v !== undefined))
