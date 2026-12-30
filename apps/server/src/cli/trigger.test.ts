import { describe, expect, it } from "vitest"
import type { Flow } from "@fl0/graph"
import { runTrigger } from "./trigger.ts"

const flow = (inputs?: unknown[]) => ({
  nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0, join: "any", config: {}, ...(inputs && { inputs }) }],
}) as unknown as Flow

describe("fl0 run's trigger", () => {
  const declared = flow([
    { key: "number", type: "number", required: true },
    { key: "dryRun", type: "boolean", required: false, default: "false" },
    { key: "issue", type: "object", required: false },
  ])

  it("converts each value to its declared type and fills in defaults", () => {
    expect(runTrigger(declared, ["number=3", "dryRun=true", 'issue={"key":"A-1"}', "sha=abc"])).toEqual({ trigger: { number: 3, dryRun: true, issue: { key: "A-1" }, sha: "abc" } })
    expect(runTrigger(declared, ["number=3"])).toEqual({ trigger: { number: 3, dryRun: false } })
  })

  it("keeps dotted keys nesting into an object input", () => {
    expect(runTrigger(declared, ["number=1", "issue.key=A-1"])).toEqual({ trigger: { number: 1, dryRun: false, issue: { key: "A-1" } } })
  })

  it("refuses a missing required input, or a value that doesn't convert, naming the input", () => {
    expect(runTrigger(declared, ["dryRun=true"])).toEqual({ error: "input number: required" })
    expect(runTrigger(declared, ["number=abc"])).toEqual({ error: "input number: takes a number" })
    // A dotted key would make an object of an input that isn't one.
    expect(runTrigger(declared, ["number.value=abc"])).toEqual({ error: "input number: takes a number" })
  })

  it("refuses a key that would reach Object.prototype", () => {
    for (const key of ["__proto__.polluted", "issue.__proto__.polluted", "constructor.prototype.polluted"]) {
      expect(runTrigger(declared, ["number=1", `${key}=yes`])).toEqual({ error: `input ${key}: is reserved` })
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it("nests under a key that every object inherits", () => {
    expect(runTrigger(flow(), ["toString.x=1"])).toEqual({ trigger: { toString: { x: "1" } } })
  })

  it("refuses a value given both whole and by its fields, in either order", () => {
    const error = { error: "input issue: given both whole and by its fields" }
    expect(runTrigger(declared, ["number=1", "issue=text", "issue.key=ABC"])).toEqual(error)
    expect(runTrigger(declared, ["number=1", "issue.key=ABC", "issue=text"])).toEqual(error)
    expect(runTrigger(flow(), ["a.b=1", "a.b.c=2"])).toEqual({ error: "input a.b: given both whole and by its fields" })
  })

  it("passes everything through as text when nothing is declared", () => {
    expect(runTrigger(flow(), ["a.b=1", "c=x=y"])).toEqual({ trigger: { a: { b: "1" }, c: "x=y" } })
  })
})
