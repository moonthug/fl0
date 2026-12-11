import { describe, expect, it } from "vitest"
import { readReply } from "./answers.ts"

describe("readReply", () => {
  const choice = { kind: "choice" as const, choices: ["Ship", "Hold"] }
  const form = { kind: "form" as const, fields: [{ name: "env", label: "Environment", choices: ["dev", "prod"] }, { name: "note", label: "Note" }] }

  it("keeps free text as typed", () => {
    expect(readReply(undefined, "  as typed ")).toEqual({ ok: true, answer: "  as typed " })
  })

  it("matches a choice ignoring case and spaces, and keeps any other reply as typed", () => {
    expect(readReply(choice, " hold \n")).toEqual({ ok: true, answer: "Hold" })
    expect(readReply(choice, "maybe")).toEqual({ ok: true, answer: "maybe" })
  })

  it("reads a form from name: value lines, by name or label, with choices matched ignoring case", () => {
    expect(readReply(form, "env: PROD\nnote: ship it: today")).toEqual({ ok: true, answer: { env: "prod", note: "ship it: today" } })
    expect(readReply(form, "- Environment: dev\n- Note:")).toEqual({ ok: true, answer: { env: "dev", note: "" } })
  })

  it("reads a form from a JSON object", () => {
    expect(readReply(form, '{"env":"dev","note":"x"}')).toEqual({ ok: true, answer: { env: "dev", note: "x" } })
  })

  it("refuses a form reply missing a field, or with a value outside a field's choices, saying what's wrong", () => {
    expect(readReply(form, "hello")).toEqual({ ok: false, problem: "missing env, note" })
    expect(readReply(form, "env: prod")).toEqual({ ok: false, problem: "missing note" })
    expect(readReply(form, "env: test\nnote: x")).toEqual({ ok: false, problem: "env must be one of: dev, prod" })
  })
})
