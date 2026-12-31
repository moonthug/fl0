import { describe, expect, it } from "vitest"
import { runSubject } from "./run-subject.ts"

describe("runSubject", () => {
  it("names a ticket by its key and title", () => {
    expect(runSubject({ issue: { key: "FL0-64", title: "Edge ids follow the node id rule", url: "https://example.invalid/FL0-64" } })).toBe("FL0-64 Edge ids follow the node id rule")
    expect(runSubject({ issue: { key: "FL0-64" } })).toBe("FL0-64")
  })

  it("names a pull request by its number and branch", () => {
    expect(runSubject({ number: 72, head: "fl0/tests-no-real-credentials", url: "https://example.invalid/pull/72" })).toBe("#72 fl0/tests-no-real-credentials")
    expect(runSubject({ number: 72 })).toBe("#72")
  })

  it("names a schedule by its cron", () => {
    expect(runSubject({ firedAt: "2026-12-17T10:15:00Z", cron: "*/15 * * * *" })).toBe("cron */15 * * * *")
  })

  it("takes the title its Flow gave it first, on one line and cut, unless that is blank", () => {
    const trigger = { issue: { key: "PROJ-1", title: "Log in" } }

    expect(runSubject(trigger, "Nightly\n  report")).toBe("Nightly report")
    expect(runSubject({}, "word ".repeat(40))).toHaveLength(80)
    expect(runSubject(trigger, "  ")).toBe("PROJ-1 Log in")
  })

  it("cuts a long title at 80 characters, with an ellipsis", () => {
    const subject = runSubject({ issue: { key: "FL0-1", title: "word ".repeat(40) } })!

    expect(subject).toHaveLength(80)
    expect(subject.startsWith("FL0-1 word word")).toBe(true)
    expect(subject.endsWith("…")).toBe(true)
  })

  it("puts a title's line breaks on one line", () => {
    expect(runSubject({ issue: { key: "FL0-2", title: "Two\n  lines" } })).toBe("FL0-2 Two lines")
  })

  it("has nothing to say about any other trigger, and never throws", () => {
    const odd = [undefined, null, {}, [], "FL0-1", 7, { key: "FL0-34" }, { issue: null }, { issue: { title: "No key" } }, { issue: { key: 5 } }, { number: "72" }, { number: NaN }, { cron: "  " }, { cron: 15 }]

    for (const trigger of odd) expect(runSubject(trigger)).toBeUndefined()
  })
})
