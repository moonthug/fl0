import { describe, expect, it } from "vitest"
import { manualInputs, parseTriggerInput, triggerFromInputs } from "./trigger-inputs.ts"
import type { Flow } from "./schema.ts"

describe("parseTriggerInput", () => {
  it("converts text to the declared type", () => {
    expect(parseTriggerInput("3", "number")).toEqual({ value: 3 })
    expect(parseTriggerInput("true", "boolean")).toEqual({ value: true })
    expect(parseTriggerInput('{"key":"A-1"}', "object")).toEqual({ value: { key: "A-1" } })
    expect(parseTriggerInput("abc", "string")).toEqual({ value: "abc" })
  })

  it("says why a value doesn't convert", () => {
    expect(parseTriggerInput("abc", "number")).toEqual({ error: "takes a number" })
    expect(parseTriggerInput("yes", "boolean")).toEqual({ error: "takes true or false" })
    expect(parseTriggerInput("[1]", "object")).toEqual({ error: "takes a JSON object" })
  })
})

describe("triggerFromInputs", () => {
  const inputs = [
    { key: "number", type: "number" as const, required: true },
    { key: "dryRun", type: "boolean" as const, required: false, default: "false" },
  ]

  it("converts declared keys, fills in defaults and passes other keys through", () => {
    expect(triggerFromInputs({ number: "3", sha: "abc" }, inputs)).toEqual({ trigger: { number: 3, dryRun: false, sha: "abc" } })
  })

  it("names a missing required input, or one that doesn't convert", () => {
    expect(triggerFromInputs({}, inputs)).toEqual({ error: "input number: required" })
    expect(triggerFromInputs({ number: "abc" }, inputs)).toEqual({ error: "input number: takes a number" })
  })
})

describe("manualInputs", () => {
  it("is the manual trigger's inputs, or none", () => {
    const flow = (trigger: object) => ({ nodes: [{ id: "start", type: "trigger", source: "manual", ...trigger }] }) as unknown as Flow
    expect(manualInputs(flow({ inputs: [{ key: "a", type: "string", required: false }] }))).toEqual([{ key: "a", type: "string", required: false }])
    expect(manualInputs(flow({}))).toEqual([])
    expect(manualInputs(flow({ source: "cron", inputs: [{ key: "a" }] }))).toEqual([])
  })
})
