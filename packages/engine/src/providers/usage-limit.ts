import type { RunnerResult } from "./runner.ts"

// The cause the engine waits out rather than failing on.
export const USAGE_LIMIT = "agent:usage_limit"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// A reset named only by its time of day that passed this recently is the one just gone, not tomorrow's.
const JUST_GONE = 15 * MINUTE

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]

// Only a limit that lifts by itself: a seat or an org without any usage would be waited on for ever.
const CLAUDE_LIMIT = /^(you've hit your|you've reached your|you're out of (extra usage|usage credits))/i

export const isClaudeLimit = (text: string): boolean => CLAUDE_LIMIT.test(text.trim().replace(/’/g, "'"))

// What an agent that ran out of its provider's usage ends with; the engine waits for resetsAt and runs it again.
export const usageLimit = (said: string, resetsAt: Date | undefined): Extract<RunnerResult, { kind: "failed" }> => ({
  kind: "failed",
  reason: `agent stopped: ${said}`,
  cause: USAGE_LIMIT,
  ...(resetsAt && { resetsAt }),
})

// When a limit's message says it resets: "resets 2:30pm (Europe/London)", "resets Jan 5, 2pm (UTC)" or "try again in 2 hours 15 minutes".
export function resetIn(text: string, now = new Date()): Date | undefined {
  return resetAfter(text, now) ?? resetAt(text, now)
}

function resetAfter(text: string, now: Date): Date | undefined {
  const said = /try again in ((?:\d+\s*(?:days?|hours?|minutes?|seconds?)[\s,]*(?:and\s+)?)+)/i.exec(text)?.[1]
  if (!said) return undefined
  const unit = { d: DAY, h: HOUR, m: MINUTE, s: 1000 }
  const ms = [...said.matchAll(/(\d+)\s*([dhms])/gi)].reduce((sum, [, n, u]) => sum + Number(n) * unit[u!.toLowerCase() as keyof typeof unit], 0)

  return new Date(now.getTime() + ms)
}

function resetAt(text: string, now: Date): Date | undefined {
  const said = /resets\s+(?:at\s+)?(?:([a-z]{3})[a-z]*\s+(\d{1,2})(?:,|\s+at)?\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)(?:\s*\(([^)]+)\))?/i.exec(text)
  if (!said) return undefined
  const [, month, day, hour, minute = "0", half, zone] = said
  const hours = (Number(hour) % 12) + (half!.toLowerCase() === "pm" ? 12 : 0)
  const today = partsIn(now, zone)
  if (!today) return undefined

  if (month && day) {
    const m = MONTHS.indexOf(month.toLowerCase())
    if (m < 0) return undefined
    const at = instantOf([today[0], m, Number(day), hours, Number(minute)], zone)

    // December naming a day in January means next year's.
    return at.getTime() < now.getTime() - 180 * DAY ? instantOf([today[0] + 1, m, Number(day), hours, Number(minute)], zone) : at
  }
  const at = instantOf([today[0], today[1], today[2], hours, Number(minute)], zone)

  return at.getTime() < now.getTime() - JUST_GONE ? instantOf([today[0], today[1], today[2] + 1, hours, Number(minute)], zone) : at
}

type Parts = [year: number, month: number, day: number, hour: number, minute: number]

// The wall clock of an instant in a time zone, this machine's when none is named; undefined for a zone that doesn't exist.
function partsIn(at: Date, timeZone?: string): Parts | undefined {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(at)
    const of = (type: string) => Number(parts.find(p => p.type === type)?.value)

    return [of("year"), of("month") - 1, of("day"), of("hour"), of("minute")]
  } catch {
    return undefined
  }
}

// The instant a zone's wall clock shows these parts: guessed as UTC, then moved by how far off the zone reads, twice for a clock change between the two.
function instantOf(wall: Parts, zone?: string): Date {
  const want = Date.UTC(...wall)
  let at = want
  for (let i = 0; i < 2; i++) at += want - Date.UTC(...partsIn(new Date(at), zone)!)

  return new Date(at)
}
