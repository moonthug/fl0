import { describe, expect, it } from "vitest"
import { isClaudeLimit, resetIn } from "./usage-limit.ts"

const iso = (text: string, now: string) => resetIn(text, new Date(now))?.toISOString()

describe("resetIn", () => {
  it.each([
    ["You've hit your 5-hour limit · resets 2:30pm (Europe/London)", "2026-07-01T10:00:00Z", "2026-07-01T13:30:00.000Z"],
    ["resets 2:30pm (Europe/London)", "2026-12-01T10:00:00Z", "2026-12-01T14:30:00.000Z"],
    // Past that time today, so it is tomorrow's.
    ["resets 1am (Europe/London)", "2026-12-01T22:00:00Z", "2026-12-02T01:00:00.000Z"],
    ["resets 12am (UTC)", "2026-12-31T22:00:00Z", "2027-01-01T00:00:00.000Z"],
    // Only just gone, so it isn't tomorrow's.
    ["resets 2:30pm (UTC)", "2026-12-01T14:31:00Z", "2026-12-01T14:30:00.000Z"],
    ["resets Jan 5, 2pm (UTC)", "2026-12-30T10:00:00Z", "2027-01-05T14:00:00.000Z"],
    ["resets 9am (America/New_York)", "2026-03-08T04:00:00Z", "2026-03-08T13:00:00.000Z"],
    ["You've hit your usage limit. Try again in 2 hours 15 minutes.", "2026-12-01T10:00:00Z", "2026-12-01T12:15:00.000Z"],
    ["Try again in 3 days and 4 hours.", "2026-12-01T10:00:00Z", "2026-12-04T14:00:00.000Z"],
  ])("reads %s at %s", (text, now, reset) => expect(iso(text, now)).toBe(reset))

  it("gives none when the message names no time, or a zone that doesn't exist", () => {
    expect(iso("You've hit your limit", "2026-12-01T10:00:00Z")).toBeUndefined()
    expect(iso("resets 2pm (Nowhere/Land)", "2026-12-01T10:00:00Z")).toBeUndefined()
  })
})

describe("isClaudeLimit", () => {
  it("knows a limit that lifts from a seat that never will, and from other refusals", () => {
    expect(isClaudeLimit("You've hit your 5-hour limit · resets 2:30pm (Europe/London)")).toBe(true)
    expect(isClaudeLimit("You’ve reached your weekly limit")).toBe(true)
    expect(isClaudeLimit("Your seat type doesn't include usage")).toBe(false)
    expect(isClaudeLimit("Not logged in · Please run /login")).toBe(false)
  })
})
