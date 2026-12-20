import type { HumanOptions } from "@fl0/graph"

// The run events the canvas reads; the server's log has more, which it ignores.
export type RunEventLite = { kind: string; runId: string; nodeId?: string; until?: string; question?: string; options?: HumanOptions; asks?: Ask[] }

// Where a human node's question was posted: the channel, and its ref there.
export type Ask = { channel: string; ref: unknown }

export type RunSummaryLite = { id: string; status: string }

export type Question = { runId: string; nodeId: string; question: string; until: string; options?: HumanOptions; asks: Ask[] }

export type FormField = Extract<HumanOptions, { kind: "form" }>["fields"][number]

// Nodes still waiting on a person: their last event is node.waiting, in a run that hasn't finished.
// A retried Run is going again, and its waits from before the retry were set aside with it (ADR 0015), so only what follows the last run.retried counts.
export function pendingQuestions(byRun: Record<string, RunEventLite[]>): Question[] {
  return Object.entries(byRun).flatMap(([runId, all]) => {
    const events = all.slice(all.findLastIndex(e => e.kind === "run.retried") + 1)
    if (events.some(e => e.kind === "run.finished")) return []
    const last = new Map<string, RunEventLite>()
    for (const e of events) if (e.nodeId && e.kind !== "node.log" && e.kind !== "channel.failed") last.set(e.nodeId, e)

    return [...last.values()].flatMap(e =>
      e.kind === "node.waiting" ? [{ runId, nodeId: e.nodeId!, question: e.question ?? "", until: e.until ?? "", ...(e.options && { options: e.options }), asks: e.asks ?? [] }] : [],
    )
  })
}

// The channels besides the canvas that a question went to, for the toast to name.
export const alsoAskedOn = (q: Question): string[] => q.asks.map(a => a.channel).filter(c => c !== "ui")

// A form's answer from what's been typed: exactly its fields, a field with choices on its first until one is picked.
export const formAnswer = (fields: FormField[], values: Record<string, string>): Record<string, string> =>
  Object.fromEntries(fields.map(f => [f.name, values[f.name] ?? f.choices?.[0] ?? ""]))
