import type { HumanAnswer, HumanOptions, ProviderId } from "@fl0/graph"
import type { Ask, CachedFrom, NodeLogEntry, NodeSkill } from "./executor.ts"
import type { NodeInput } from "./node-input.ts"
import type { Tokens } from "./providers/runner.ts"
import type { Workspace } from "./workspaces.ts"

export type RunStatus = "succeeded" | "failed" | "stuck" | "stopped"

// index is the child's place among the node's child Runs, and visit how many times the node had run before, so a Run let go and run again finds its own.
export type RunParent = { runId: string; nodeId: string; index?: number; visit?: number }

export type NodeLimits = { budgetUsd?: number; maxAttempts?: number }

export type RunEvent =
  // parent is the Run and subflow node that started this one as a child; a Run started any other way has none.
  // flowHash names the graph it started on among those under flowVersion (ADR 0018); Runs from before it have none.
  // noCache: every `cache: "tree"` Node runs its command, as `fl0 run --no-cache` asks.
  | { kind: "run.started"; runId: string; flowId: string; flowVersion: number; flowHash?: string; trigger: unknown; title?: string; parent?: RunParent; startedWhileOff?: true; noCache?: true }
  // Limits for this Run alone, over the Flow's; each one set wins over earlier ones, field by field. by is who set them.
  | { kind: "run.limits"; runId: string; budgetUsd?: number; nodes?: Record<string, NodeLimits>; by: string }
  // input is what this attempt was given, masked (ADR 0025); Runs from before it have none.
  | { kind: "node.started"; runId: string; nodeId: string; input?: NodeInput }
  // Ready, but every agent slot in the folder is taken; the Runs named hold them. It starts once one frees up.
  | { kind: "node.queued"; runId: string; nodeId: string; provider: ProviderId; holders: { runId: string; flowId: string; nodeId: string }[] }
  // One line of what a node did as it ran, for people to read back; it changes no state.
  | { kind: "node.log"; runId: string; nodeId: string; entry: NodeLogEntry }
  | { kind: "node.waiting"; runId: string; nodeId: string; until: string; question?: string; options?: HumanOptions; asks?: Ask[] }
  // channel and by say where the answer came from and who gave it; older runs have neither.
  | { kind: "node.answered"; runId: string; nodeId: string; answer: HumanAnswer; channel?: string; by?: string }
  // A human node's channel couldn't ask, or close its question; the node goes on without it.
  | { kind: "channel.failed"; runId: string; nodeId: string; channel: string; reason: string }
  // Nobody answered a waiting node in time; its timeout port's edges, or else its failure, follow.
  // port says which way the node went, for the canvas to show; older runs have none.
  | { kind: "node.timed-out"; runId: string; nodeId: string; reason: string; port?: string }
  // On an attempt's result, costUsd is what that attempt added; sessionUsd is the running total of the session it resumed, from a provider that reports one.
  // cacheKey is what a `cache: "tree"` Node's attempt is keyed by, set only on one a later attempt may reuse; cached names the result event this attempt reused instead of running.
  | { kind: "node.finished"; runId: string; nodeId: string; output: unknown; costUsd: number; sessionId?: string; sessionUsd?: number; skills?: NodeSkill[]; port?: string; tokens?: Tokens; cacheKey?: string; cached?: CachedFrom }
  | { kind: "node.failed"; runId: string; nodeId: string; reason: string; cause?: string; costUsd?: number; sessionId?: string; sessionUsd?: number; skills?: NodeSkill[]; tokens?: Tokens; cacheKey?: string; cached?: CachedFrom }
  // An attempt failed with a cause its retry policy covers; the node runs again after delaySec. Only the last failure writes node.failed.
  // until and provider: it ran out of that provider's usage, so it waits for the reset instead, and attempt `attempt` is tried again, none used up (ADR 0036). oneModel: the provider's other models still work.
  | { kind: "node.retrying"; runId: string; nodeId: string; attempt: number; cause: string; delaySec: number; reason: string; costUsd?: number; sessionId?: string; sessionUsd?: number; tokens?: Tokens; until?: string; provider?: ProviderId; oneModel?: true }
  // Only waiting nodes are left, so the run is parked until an answer or a timeout; lists it as waiting whatever ran last.
  // until: something it waits for is a time, not a person, so the engine goes on by itself then (ADR 0036).
  | { kind: "run.waiting"; runId: string; nodeIds: string[]; until?: string }
  // A run.waiting with an until is over: its work, or its child Run's, goes on.
  | { kind: "run.resumed"; runId: string }
  | { kind: "edge.taken"; runId: string; edgeId: string; traversal: number }
  // An Edge that would have been taken had it not reached its maxTraversals, when the Run went on another way; a retry from its Node goes round again.
  | { kind: "edge.spent"; runId: string; edgeId: string }
  // The run was stopped, or a node failed uncaught, and it took its failure edge from "run"; it finishes with this status once that path is done.
  | { kind: "run.failed-over"; runId: string; status: RunStatus; reason: string; cause: string }
  // overspentUsd: how far the run's spend went past the budget in force, set only when it did.
  | { kind: "run.finished"; runId: string; status: RunStatus; reason?: string; overspentUsd?: number }
  // The finished Run goes on from Node `from`: it and what ran after it are as if never run (ADR 0015). by is who retried it; key is the store Node visit that asked, when a Flow did.
  // noCache: from here on every `cache: "tree"` Node runs its command, as `fl0 retry --no-cache` asks.
  | { kind: "run.retried"; runId: string; from: string; by: string; key?: string; noCache?: true }
  // `inherited`: a child Run's, taken from its parent, which alone closes it. `stack`: the blocker's branch it is built on, and that branch's head then.
  | { kind: "workspace.opened"; runId: string; workspace: Workspace; inherited?: true; stack?: Stack }
  | { kind: "workspace.removed"; runId: string; path: string }
  | { kind: "workspace.kept"; runId: string; path: string; reason: string }

// A stacked Run's blocker, logged on workspace.opened as run.started comes before the head SHA is known; RunState's trigger carries it as `trigger.stack`.
export type Stack = { on: string; pr: number; branch: string; sha: string }

export type Stamped<E extends RunEvent = RunEvent> = E & { seq: number; at: string }

export type Listener = (event: Stamped) => void

// Which reused result a `cache: "tree"` Node looks for: its key, among Runs of the same Flow version (and graph, when flowHash is known).
export type CacheQuery = { runId: string; flowId: string; flowVersion: number; flowHash?: string; nodeId: string; cacheKey: string }

export type CacheHit = Stamped<Extract<RunEvent, { kind: "node.finished" | "node.failed" }>>

// The newest attempt with the key that ran its command, never one that itself reused another.
export const isCacheHit = (e: Stamped, q: Pick<CacheQuery, "nodeId" | "cacheKey">): e is CacheHit =>
  (e.kind === "node.finished" || e.kind === "node.failed") && e.nodeId === q.nodeId && e.cacheKey === q.cacheKey && !e.cached

export interface EventLog {
  append(event: RunEvent): Stamped
  // Looks across Runs for a reusable attempt; a log without it offers only the asking Run's own.
  cacheHit?(query: CacheQuery): CacheHit | undefined
  // afterSeq leaves out Events up to and including it, so a follower reads only what is new.
  read(runId: string, afterSeq?: number): Stamped[]
  // The run.started of every child Run a Run's subflow nodes started, oldest first.
  children(runId: string): Stamped<Extract<RunEvent, { kind: "run.started" }>>[]
  subscribe(runId: string, listener: Listener): () => void
}

// Fans appended events out to subscribers of their run; shared by every EventLog.
export class Listeners {
  private byRun = new Map<string, Set<Listener>>()

  notify(event: Stamped) {
    this.byRun.get(event.runId)?.forEach(listener => listener(event))
  }

  add(runId: string, listener: Listener): () => void {
    const set = this.byRun.get(runId) ?? new Set()
    set.add(listener)
    this.byRun.set(runId, set)

    return () => set.delete(listener)
  }
}

export class MemoryEventLog implements EventLog {
  private events: Stamped[] = []
  private listeners = new Listeners()

  append(event: RunEvent): Stamped {
    const stamped = { ...event, seq: this.events.length + 1, at: new Date().toISOString() }
    this.events.push(stamped)
    this.listeners.notify(stamped)

    return stamped
  }

  read(runId: string, afterSeq = 0): Stamped[] {
    return this.events.filter(e => e.runId === runId && e.seq > afterSeq)
  }

  cacheHit(q: CacheQuery): CacheHit | undefined {
    const same = new Set(this.events.filter(e => e.kind === "run.started" && e.flowId === q.flowId && e.flowVersion === q.flowVersion && (!q.flowHash || !e.flowHash || e.flowHash === q.flowHash)).map(e => e.runId))

    return this.events.findLast((e): e is CacheHit => same.has(e.runId) && isCacheHit(e, q))
  }

  children(runId: string) {
    return this.events.filter((e): e is Stamped<Extract<RunEvent, { kind: "run.started" }>> => e.kind === "run.started" && e.parent?.runId === runId)
  }

  subscribe(runId: string, listener: Listener): () => void {
    return this.listeners.add(runId, listener)
  }
}
