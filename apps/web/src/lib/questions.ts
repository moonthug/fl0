// The run events the canvas reads; the server's log has more, which it ignores.
export type RunEventLite = { kind: string; runId: string; nodeId?: string; until?: string; question?: string }

export type RunSummaryLite = { id: string; status: string }

export type Question = { runId: string; nodeId: string; question: string; until: string }

// Nodes still waiting on a person: their last event is node.waiting, in a run that hasn't finished.
export function pendingQuestions(byRun: Record<string, RunEventLite[]>): Question[] {
  return Object.entries(byRun).flatMap(([runId, events]) => {
    if (events.some(e => e.kind === "run.finished")) return []
    const last = new Map<string, RunEventLite>()
    for (const e of events) if (e.nodeId) last.set(e.nodeId, e)

    return [...last.values()].flatMap(e =>
      e.kind === "node.waiting" ? [{ runId, nodeId: e.nodeId!, question: e.question ?? "", until: e.until ?? "" }] : [],
    )
  })
}
