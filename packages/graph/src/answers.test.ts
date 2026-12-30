import { describe, expect, it } from "vitest"
import { editedFields, readReply } from "./answers.ts"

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

  describe("a form with values", () => {
    const draft = { kind: "form" as const, fields: [{ name: "title", label: "Title", value: "Fix login" }, { name: "go", label: "Go", choices: ["yes", "no"], value: "yes" }, { name: "note", label: "Note" }] }
    const prefilled = { kind: "form" as const, fields: draft.fields.slice(0, 2) }

    it("keeps every value on a reply of ok", () => {
      expect(readReply(prefilled, " OK ")).toEqual({ ok: true, answer: { title: "Fix login", go: "yes" } })
    })

    it("fills fields a reply leaves out from their values", () => {
      expect(readReply(draft, "title: Fix sign-in\nnote: x")).toEqual({ ok: true, answer: { title: "Fix sign-in", go: "yes", note: "x" } })
    })

    it("takes a choice sent on its own as the answer to the field that offers it", () => {
      expect(readReply(prefilled, " No ")).toEqual({ ok: true, answer: { title: "Fix login", go: "no" } })
      expect(readReply(prefilled, "no\ntitle: Fix sign-in")).toEqual({ ok: true, answer: { title: "Fix sign-in", go: "no" } })
    })

    it("refuses a reply with a line it can't read, rather than keep the values it may have meant to change", () => {
      expect(readReply(prefilled, "no thanks")).toEqual({ ok: false, problem: '"no thanks" isn\'t a field or one of the choices' })
      expect(readReply(prefilled, "og: no")).toEqual({ ok: false, problem: '"og: no" isn\'t a field or one of the choices' })
      expect(readReply(prefilled, " ")).toEqual({ ok: false, problem: "it names no field" })
      expect(readReply(prefilled, '{"og":"no"}')).toEqual({ ok: false, problem: '"og" isn\'t a field or one of the choices' })
    })

    it("keeps a prefilled choice exactly, and matches a typed one exactly before ignoring case", () => {
      const cased = { kind: "form" as const, fields: [{ name: "region", label: "Region", choices: ["US", "us"], value: "us" }] }

      expect(readReply(cased, "ok")).toEqual({ ok: true, answer: { region: "us" } })
      expect(readReply(cased, "region: US")).toEqual({ ok: true, answer: { region: "US" } })
      expect(readReply(cased, "region: us")).toEqual({ ok: true, answer: { region: "us" } })
    })

    it("refuses a reply that gives one field two different answers, by name, label or a choice on its own", () => {
      expect(readReply(prefilled, "Go: yes\nno")).toEqual({ ok: false, problem: "go is given two different answers" })
      expect(readReply(prefilled, '{"go":"yes","Go":"no"}')).toEqual({ ok: false, problem: "go is given two different answers" })
      expect(readReply(prefilled, "go: yes\nYes")).toEqual({ ok: true, answer: { title: "Fix login", go: "yes" } })
    })

    it("still needs a field without a value", () => {
      expect(readReply(draft, "ok")).toEqual({ ok: false, problem: "missing note" })
      expect(readReply(draft, "title: y")).toEqual({ ok: false, problem: "missing note" })
    })
  })
})

describe("editedFields", () => {
  const options = { kind: "form" as const, fields: [{ name: "title", label: "Title", value: "Fix login" }, { name: "note", label: "Note" }] }

  it("lists the fields with a value whose answer differs from it, ignoring surrounding space", () => {
    expect(editedFields(options, { title: " Fix login ", note: "x" })).toEqual([])
    expect(editedFields(options, { title: "Fix sign-in", note: "x" })).toEqual(["title"])
  })

  it("is empty for answers that aren't a form's", () => {
    expect(editedFields(undefined, "yes")).toEqual([])
    expect(editedFields({ kind: "choice", choices: ["a"] }, "a")).toEqual([])
  })
})
