import { describe, expect, it } from "vitest"
import { markdownBlocks, markdownMarks, markdownSpans } from "./markdown.ts"

describe("markdownSpans", () => {
  it("reads bold, italic and code, and leaves the rest as text", () => {
    expect(markdownSpans("The word is **lantern**, `ok` and *maybe*.")).toEqual([
      { kind: "text", text: "The word is " },
      { kind: "strong", text: "lantern" },
      { kind: "text", text: ", " },
      { kind: "code", text: "ok" },
      { kind: "text", text: " and " },
      { kind: "em", text: "maybe" },
      { kind: "text", text: "." },
    ])
  })

  it("leaves underscores inside a word alone, as in snake_case_names", () => {
    expect(markdownSpans("edit snake_case_name and _this_")).toEqual([
      { kind: "text", text: "edit snake_case_name and " },
      { kind: "em", text: "this" },
    ])
  })

  it("keeps markers inside code as they are, and an unclosed marker as text", () => {
    expect(markdownSpans("`a **b**` and 2 * 3")).toEqual([
      { kind: "code", text: "a **b**" },
      { kind: "text", text: " and 2 * 3" },
    ])
  })
})

describe("markdownBlocks", () => {
  it("splits paragraphs, headings, lists and code fences", () => {
    const text = "# Plan\n\nFirst line\nsecond line\n\n- one\n- **two**\n\n1. a\n2. b\n\n```ts\nconst x = 1\n\nx++\n```"

    expect(markdownBlocks(text)).toEqual([
      { kind: "heading", spans: [{ kind: "text", text: "Plan" }] },
      { kind: "para", spans: [{ kind: "text", text: "First line\nsecond line" }] },
      { kind: "list", ordered: false, items: [[{ kind: "text", text: "one" }], [{ kind: "strong", text: "two" }]] },
      { kind: "list", ordered: true, items: [[{ kind: "text", text: "a" }], [{ kind: "text", text: "b" }]] },
      { kind: "code", text: "const x = 1\n\nx++" },
    ])
  })

  it("keeps an unclosed code fence's text, so a cut message still reads", () => {
    expect(markdownBlocks("```\nhalf")).toEqual([{ kind: "code", text: "half" }])
  })
})

describe("links", () => {
  it("reads a link's text and an http, https or mailto address", () => {
    expect(markdownSpans("See [the ADR](https://x.dev/adr) or [mail](mailto:a@b.c).")).toEqual([
      { kind: "text", text: "See " },
      { kind: "link", text: "the ADR", href: "https://x.dev/adr" },
      { kind: "text", text: " or " },
      { kind: "link", text: "mail", href: "mailto:a@b.c" },
      { kind: "text", text: "." },
    ])
  })

  it("keeps a link to any other scheme as plain text, and HTML as text", () => {
    expect(markdownSpans("[x](javascript:alert(1)) <b>hi</b>")).toEqual([{ kind: "text", text: "[x](javascript:alert(1)) <b>hi</b>" }])
  })
})

describe("markdownMarks", () => {
  it("splits raw markdown into its marks and its text, losing nothing", () => {
    const text = "# Plan\n- **one** and `x`\n1. [doc](https://x.dev)"
    const parts = markdownMarks(text)
    expect(parts.map(p => p.text).join("")).toBe(text)
    expect(parts.filter(p => p.mark).map(p => p.text)).toEqual(["#", "-", "**", "**", "`", "`", "1.", "[", "](https://x.dev)"])
  })
})
