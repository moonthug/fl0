import { describe, expect, it } from "vitest"
import { readReply } from "./answers.ts"
import { HumanOptions } from "./schema.ts"
import { renderOptions } from "./templates.ts"

const pick: HumanOptions = { kind: "pick", choices: ["Cap retries", "Raise budget", "Fix the parser"] }

describe("pick options", () => {
  it("parses a fixed list or one whole template, and refuses a doubled choice", () => {
    expect(HumanOptions.safeParse(pick).success).toBe(true)
    expect(HumanOptions.safeParse({ kind: "pick", choices: "{{nodes.keep.output.titles}}" }).success).toBe(true)
    expect(HumanOptions.safeParse({ kind: "pick", choices: "titles: {{nodes.keep.output.titles}}" }).success).toBe(false)
    expect(HumanOptions.safeParse({ kind: "pick", choices: ["a", "a"] }).success).toBe(false)
  })

  it("renders a whole template to the list it names", () => {
    const ctx = { nodes: { keep: { output: { titles: ["One", "Two", "One"] } } } }

    expect(renderOptions({ kind: "pick", choices: "{{nodes.keep.output.titles}}" }, ctx)).toEqual({ kind: "pick", choices: ["One", "Two"] })
  })

  it("renders a template that isn't a list of text to no choices", () => {
    expect(renderOptions({ kind: "pick", choices: "{{nodes.keep.output}}" }, { nodes: { keep: { output: { a: 1 } } } })).toEqual({ kind: "pick", choices: [] })
  })

  it("reads a typed reply of numbers or names, or none, and refuses one out of range", () => {
    expect(readReply(pick, "1, 3")).toEqual({ ok: true, answer: ["Cap retries", "Fix the parser"] })
    expect(readReply(pick, "raise budget")).toEqual({ ok: true, answer: ["Raise budget"] })
    expect(readReply(pick, " None ")).toEqual({ ok: true, answer: [] })
    expect(readReply(pick, "4")).toMatchObject({ ok: false })
  })
})
