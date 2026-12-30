import type { ChildEnd } from "@fl0/db"

const SHORT = 44
// A label like "Changes asked for" reads as a phrase without its last preposition: "changes asked".
const DANGLING = /\s+(for|to|by|of|on|with)$/
const ENDED_BADLY = new Set(["failed", "stuck", "stopped"])

// Cut at a word, so the phrase never ends mid-word.
function shorten(text: string): string {
  if (text.length <= SHORT) return text
  const cut = text.slice(0, SHORT + 1)
  const space = cut.lastIndexOf(" ")

  return `${(space > 0 ? cut.slice(0, space) : cut.slice(0, SHORT)).trimEnd()}…`
}

// A child Run's outcome in one short phrase for its row under its parent: why it went wrong, the pull request it opened, or the End Node it reached.
export function runOutcome(run: { status: string; reason?: string }, end: ChildEnd, endLabels: Map<string, string>): string | undefined {
  if (ENDED_BADLY.has(run.status)) return run.reason ? shorten(run.reason) : undefined
  if (end.endReason) return shorten(end.endReason)
  if (end.pr !== undefined) return `PR #${end.pr}`
  const label = end.endNodeId && endLabels.get(end.endNodeId)

  return label ? shorten(label.toLowerCase().replace(DANGLING, "")) : undefined
}
