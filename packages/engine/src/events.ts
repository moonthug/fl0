export type RunEvent =
  | { kind: "run.started"; runId: string; flowId: string; flowVersion: number; trigger: unknown }
  | { kind: "node.started"; runId: string; nodeId: string }
  | { kind: "node.waiting"; runId: string; nodeId: string; until: string }
  | { kind: "node.finished"; runId: string; nodeId: string; output: unknown; costUsd: number }
  | { kind: "node.failed"; runId: string; nodeId: string; reason: string }
  | { kind: "edge.taken"; runId: string; edgeId: string; traversal: number }
  | { kind: "run.finished"; runId: string; status: "succeeded" | "failed" | "stopped" }

export type Stamped<E extends RunEvent = RunEvent> = E & { seq: number; at: string }

export interface EventLog {
  append(event: RunEvent): Stamped
  read(runId: string): Stamped[]
  subscribe(runId: string, listener: (event: Stamped) => void): () => void
}

export class MemoryEventLog implements EventLog {
  private events: Stamped[] = []
  private listeners = new Map<string, Set<(event: Stamped) => void>>()

  append(event: RunEvent): Stamped {
    const stamped = { ...event, seq: this.events.length + 1, at: new Date().toISOString() }
    this.events.push(stamped)
    this.listeners.get(event.runId)?.forEach(listener => listener(stamped))

    return stamped
  }

  read(runId: string): Stamped[] {
    return this.events.filter(e => e.runId === runId)
  }

  subscribe(runId: string, listener: (event: Stamped) => void): () => void {
    const set = this.listeners.get(runId) ?? new Set()
    set.add(listener)
    this.listeners.set(runId, set)

    return () => set.delete(listener)
  }
}
