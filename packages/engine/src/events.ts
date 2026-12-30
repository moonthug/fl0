import type { HumanAnswer, HumanOptions, ProviderId } from "@fl0/graph"
import type { Ask, NodeLogEntry, NodeSkill } from "./executor.ts"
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
  | { kind: "run.started"; runId: string; flowId: string; flowVersion: number; flowHash?: string; trigger: unknown; parent?: RunParent; startedWhileOff?: true }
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
  | { kind: "node.finished"; runId: string; nodeId: string; output: unknown; costUsd: number; sessionId?: string; sessionUsd?: number; skills?: NodeSkill[]; port?: string; tokens?: Tokens }
  | { kind: "node.failed"; runId: string; nodeId: string; reason: string; cause?: string; costUsd?: number; sessionId?: string; sessionUsd?: number; skills?: NodeSkill[]; tokens?: Tokens }
  // An attempt failed with a cause its retry policy covers; the node runs again after delaySec. Only the last failure writes node.failed.
  | { kind: "node.retrying"; runId: string; nodeId: string; attempt: number; cause: string; delaySec: number; reason: string; costUsd?: number; sessionId?: string; sessionUsd?: number; tokens?: Tokens }
  // Only waiting nodes are left, so the run is parked until an answer or a timeout; lists it as waiting whatever ran last.
  | { kind: "run.waiting"; runId: string; nodeIds: string[] }
  | { kind: "edge.taken"; runId: string; edgeId: string; traversal: number }
  // The run was stopped, or a node failed uncaught, and it took its failure edge from "run"; it finishes with this status once that path is done.
  | { kind: "run.failed-over"; runId: string; status: RunStatus; reason: string; cause: string }
  // overspentUsd: how far the run's spend went past the budget in force, set only when it did.
  | { kind: "run.finished"; runId: string; status: RunStatus; reason?: string; overspentUsd?: number }
  // The finished Run goes on from Node `from`: it and what ran after it are as if never run (ADR 0015). by is who retried it; key is the store Node visit that asked, when a Flow did.
  | { kind: "run.retried"; runId: string; from: string; by: string; key?: string }
  // `inherited`: a child Run's, taken from its parent, which alone closes it.
  | { kind: "workspace.opened"; runId: string; workspace: Workspace; inherited?: true }
  | { kind: "workspace.removed"; runId: string; path: string }
  | { kind: "workspace.kept"; runId: string; path: string; reason: string }

export type Stamped<E extends RunEvent = RunEvent> = E & { seq: number; at: string }

export type Listener = (event: Stamped) => void

export interface EventLog {
  append(event: RunEvent): Stamped
  read(runId: string): Stamped[]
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

  read(runId: string): Stamped[] {
    return this.events.filter(e => e.runId === runId)
  }

  children(runId: string) {
    return this.events.filter((e): e is Stamped<Extract<RunEvent, { kind: "run.started" }>> => e.kind === "run.started" && e.parent?.runId === runId)
  }

  subscribe(runId: string, listener: Listener): () => void {
    return this.listeners.add(runId, listener)
  }
}
