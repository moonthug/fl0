import { describe, expect, it } from "vitest"
import { answerProblem, readAnswer } from "./answers.ts"

describe("readAnswer", () => {
  it("takes a string, a list of strings or an object of strings, and nothing else", () => {
    expect(readAnswer("yes")).toBe("yes")
    expect(readAnswer(["a", "b"])).toEqual(["a", "b"])
    expect(readAnswer({ env: "prod" })).toEqual({ env: "prod" })
    for (const bad of [undefined, 3, null, ["a", 3], { env: 3 }]) expect(readAnswer(bad)).toBeUndefined()
  })
})

describe("answerProblem", () => {
  const choice = { kind: "choice" as const, choices: ["ship", "hold"] }
  const form = { kind: "form" as const, fields: [{ name: "env", label: "Env", choices: ["dev", "prod"] }, { name: "note", label: "Note" }] }

  it("takes any string without options", () => {
    expect(answerProblem(undefined, "anything")).toBeUndefined()
    expect(answerProblem(undefined, { a: "b" })).toBe("the answer must be text")
  })

  it("takes only one of the choices", () => {
    expect(answerProblem(choice, "hold")).toBeUndefined()
    expect(answerProblem(choice, "maybe")).toBe("the answer must be one of: ship, hold")
    expect(answerProblem(choice, { a: "hold" })).toBe("the answer must be one of: ship, hold")
  })

  it("takes a pick as a list of its choices, maybe empty", () => {
    const pick = { kind: "pick" as const, choices: ["ship", "hold"] }
    expect(answerProblem(pick, ["hold"])).toBeUndefined()
    expect(answerProblem(pick, [])).toBeUndefined()
    expect(answerProblem(pick, ["maybe"])).toBe("the answer must be a list of any of: ship, hold")
    expect(answerProblem(pick, "hold")).toBe("the answer must be a list of any of: ship, hold")
    expect(answerProblem(form, ["prod"])).toBe("the answer must be an object with env, note")
  })

  it("takes a form with exactly its fields, each field with choices taking one of them", () => {
    expect(answerProblem(form, { env: "prod", note: "" })).toBeUndefined()
    expect(answerProblem(form, "prod")).toBe("the answer must be an object with env, note")
    expect(answerProblem(form, { env: "prod" })).toBe("the answer must be an object with env, note")
    expect(answerProblem(form, { env: "prod", note: "x", extra: "y" })).toBe("the answer must be an object with env, note")
    expect(answerProblem(form, { env: "test", note: "x" })).toBe("env must be one of: dev, prod")
  })
})
