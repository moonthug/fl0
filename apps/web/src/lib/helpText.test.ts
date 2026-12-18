import { describe, expect, it } from "vitest"
import { parseHelp, parseLine } from "./helpText.ts"

describe("parseLine", () => {
  it("marks backtick spans as code and leaves the rest as text", () => {
    expect(parseLine("Such as `0 12 * * *` for noon.")).toEqual([
      { code: false, text: "Such as " },
      { code: true, text: "0 12 * * *" },
      { code: false, text: " for noon." },
    ])
  })

  it("keeps a {{…}} inside code exactly as written", () => {
    expect(parseLine("`{{trigger.issue.key}}`")).toEqual([{ code: true, text: "{{trigger.issue.key}}" }])
  })

  it("holds single backticks inside a double-backtick span, without its padding", () => {
    expect(parseLine("``edges.`retry-build`.traversals < 2``")).toEqual([{ code: true, text: "edges.`retry-build`.traversals < 2" }])
    expect(parseLine("`` `x` ``")).toEqual([{ code: true, text: "`x`" }])
  })

  it("shows an unclosed backtick literally", () => {
    expect(parseLine("a ` b")).toEqual([{ code: false, text: "a ` b" }])
    expect(parseLine("`ok` and ` stray")).toEqual([{ code: true, text: "ok" }, { code: false, text: " and ` stray" }])
  })
})

describe("parseHelp", () => {
  it("parts paragraphs at blank lines and keeps each line break", () => {
    expect(parseHelp("Lead.\nSecond line.\n\n`sh`\n`-c`")).toEqual([
      [[{ code: false, text: "Lead." }], [{ code: false, text: "Second line." }]],
      [[{ code: true, text: "sh" }], [{ code: true, text: "-c" }]],
    ])
  })

  it("reads plain text with no backticks as one paragraph of one line", () => {
    expect(parseHelp("Just text.")).toEqual([[[{ code: false, text: "Just text." }]]])
  })
})
