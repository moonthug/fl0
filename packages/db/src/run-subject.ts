const MAX = 80

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ") : undefined)

const cut = (subject: string): string => (subject.length > MAX ? `${subject.slice(0, MAX - 1).trimEnd()}…` : subject)

const join = (...parts: (string | undefined)[]): string => parts.filter(Boolean).join(" ")

// What a Run is about, in a line, from the trigger that started it: its ticket, pull request or schedule.
export function runSubject(trigger: unknown): string | undefined {
  if (!isRecord(trigger)) return undefined

  const { issue, number, head, cron } = trigger
  const key = isRecord(issue) ? text(issue.key) : undefined
  if (isRecord(issue) && key) return cut(join(key, text(issue.title)))

  if (typeof number === "number" && Number.isFinite(number)) return cut(join(`#${number}`, text(head)))

  const schedule = text(cron)
  if (schedule) return cut(`cron ${schedule}`)

  return undefined
}
