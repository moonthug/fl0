const MAX = 80

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ") : undefined)

const cut = (subject: string): string => (subject.length > MAX ? `${subject.slice(0, MAX - 1).trimEnd()}…` : subject)

const join = (...parts: (string | undefined)[]): string => parts.filter(Boolean).join(" ")

// What a Run is about, in a line: the title its Flow gave it, or else the ticket, pull request or schedule of the trigger that started it.
export function runSubject(trigger: unknown, title?: string): string | undefined {
  const given = text(title)
  if (given) return cut(given)
  if (!isRecord(trigger)) return undefined

  const { issue, number, head, cron } = trigger
  const key = isRecord(issue) ? text(issue.key) : undefined
  if (isRecord(issue) && key) return cut(join(key, text(issue.title)))

  if (typeof number === "number" && Number.isFinite(number)) return cut(join(`#${number}`, text(head)))

  const schedule = text(cron)
  if (schedule) return cut(`cron ${schedule}`)

  return undefined
}
