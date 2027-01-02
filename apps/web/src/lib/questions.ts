import { choicesOf, type HumanOptions } from "@fl0/graph"

// The run events the canvas reads; the server's log has more, which it ignores.
export type RunEventLite = { kind: string; runId: string; seq?: number; nodeId?: string; until?: string; question?: string; options?: HumanOptions; asks?: Ask[]; output?: unknown; entry?: { kind: string; text?: string } }

// Where a human node's question was posted: the channel, and its ref there.
export type Ask = { channel: string; ref: unknown }

export type RunSummaryLite = { id: string; status: string }

// `wait` is the seq of the node.waiting it shows, sent with the answer so the server can tell it from a later visit's question.
export type Question = { runId: string; nodeId: string; question: string; until: string; options?: HumanOptions; asks: Ask[]; wait?: number }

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
      e.kind === "node.waiting" ? [{ runId, nodeId: e.nodeId!, question: e.question ?? "", until: e.until ?? "", ...(e.options && { options: e.options }), asks: e.asks ?? [], ...(e.seq !== undefined && { wait: e.seq }) }] : [],
    )
  })
}

// The channels besides the canvas that a question went to, for the toast to name.
export const alsoAskedOn = (q: Question): string[] => q.asks.map(a => a.channel).filter(c => c !== "ui")

// A form's answer from what's been typed: exactly its fields, an untouched one on its prefilled value, else its first choice.
export const formAnswer = (fields: FormField[], values: Record<string, string>): Record<string, string> =>
  Object.fromEntries(fields.map(f => [f.name, values[f.name] ?? f.value ?? choicesOf(f)?.[0] ?? ""]))

// Time left to answer, as the dock's badge reads it; under 15 minutes it is urgent.
export function timeLeft(q: Question, now: number): { label: string; urgent: boolean } {
  const minutes = Math.max(0, Math.floor((new Date(q.until).getTime() - now) / 60_000))
  const hours = Math.floor(minutes / 60)
  const label = hours ? (minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`) : `${minutes}m`

  return { label, urgent: minutes < 15 }
}

// A Run's subject is a ticket key and title in one string, or only a title.
export function splitSubject(subject?: string): { key?: string; title?: string } {
  if (!subject) return {}
  const m = /^([A-Z][A-Z0-9]+-\d+)\s+(.*)$/s.exec(subject)

  return m ? { key: m[1], title: m[2] } : { title: subject }
}

// The ticket or pull request a Run's title starts with; a Flow's own title may start with neither.
export const refIn = (subject?: string): string | undefined => /^(?:#\d+|[A-Z][A-Z0-9]+-\d+)(?=\s|$)/.exec(subject ?? "")?.[0]

// What led to the question: the last text, or else the output, of the Node that finished just before the human Node started.
export function ledTo(all: RunEventLite[], q: Question): string | undefined {
  const events = all.slice(all.findLastIndex(e => e.kind === "run.retried") + 1)
  const started = events.findLastIndex(e => e.nodeId === q.nodeId && e.kind === "node.started")
  const before = events.slice(0, started < 0 ? events.length : started)
  const finished = before.findLast(e => e.kind === "node.finished" && e.nodeId !== q.nodeId)
  if (!finished) return undefined
  const text = before.findLast(e => e.kind === "node.log" && e.nodeId === finished.nodeId && e.entry?.kind === "text")?.entry?.text
  if (text) return text
  if (finished.output === undefined || finished.output === null) return undefined

  if (typeof finished.output === "string") return finished.output
  // A script or gate's output wraps what it printed, which is what a person reads.
  const stdout = (finished.output as { stdout?: unknown }).stdout
  if (typeof stdout === "string" && stdout.trim()) return stdout

  return JSON.stringify(finished.output, null, 2)
}
