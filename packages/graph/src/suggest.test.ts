import { describe, expect, it } from "vitest"
import { COMMAND_OUTPUT, type OutputCatalog } from "./references.ts"
import { Flow } from "./schema.ts"
import { CLAUDE_MODELS, SUGGEST_LIMITS, SuggestRequest, suggestContext, suggestKindOf } from "./suggest.ts"

const at = { x: 0, y: 0 }
const payload = { type: "object", properties: { issue: { type: "object", properties: { key: { type: "string" } } } } }
const catalog: OutputCatalog = { tracker: { ops: {}, triggers: { ready: payload } } }

// start → plan → test → ship; side hangs off start and never reaches ship's branch ahead of it.
const flow = Flow.parse({
  id: "demo",
  name: "Demo",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "adapter", adapter: "tracker", event: "ready", ...at },
    { id: "plan", type: "agent", label: "Plan", prompt: "Plan it", output: { type: "object" }, ...at },
    { id: "test", type: "gate", label: "Test", cmd: ["make", "test"], ...at },
    { id: "ship", type: "agent", label: "Ship", prompt: "Ship {{nodes.plan.output.summary}}", output: {}, model: "claude-haiku-5-5", ...at },
    { id: "side", type: "script", label: "Side", cmd: ["true"], ...at },
  ],
  edges: [
    { id: "a", from: { node: "start", port: "out" }, to: { node: "plan", port: "in" } },
    { id: "b", from: { node: "plan", port: "out" }, to: { node: "test", port: "in" } },
    { id: "c", from: { node: "test", port: "pass" }, to: { node: "ship", port: "in" } },
    { id: "d", from: { node: "start", port: "out" }, to: { node: "side", port: "in" } },
  ],
})

const context = suggestContext(flow, "ship", "prompt", catalog)

describe("suggestContext", () => {
  it("lists the upstream nodes with their output schemas, and none that can't have run first", () => {
    expect(context.upstream).toEqual([
      { id: "start", type: "trigger", label: "Start", output: payload },
      { id: "plan", type: "agent", label: "Plan", output: { type: "object" } },
      { id: "test", type: "gate", label: "Test", output: COMMAND_OUTPUT },
    ])
  })

  it("gives the node's other settings, without the field being suggested or where it sits on the canvas", () => {
    expect(context.node).toMatchObject({ id: "ship", type: "agent", label: "Ship" })
    expect(context.node.settings).toMatchObject({ model: "claude-haiku-5-5", output: {} })
    expect(Object.keys(context.node.settings)).not.toEqual(expect.arrayContaining(["prompt"]))
    expect(Object.keys(context.node.settings)).not.toContain("x")
  })

  it("carries the Flow's name and the trigger's payload schema", () => {
    expect(context.flow).toEqual({ name: "Demo" })
    expect(context.trigger).toEqual(payload)
  })
})

describe("suggestKindOf", () => {
  it("offers the main text field of each node type that has one", () => {
    expect(suggestKindOf("agent", "prompt")).toBe("prompt")
    expect(suggestKindOf("script", "cmd")).toBe("command")
    expect(suggestKindOf("gate", "cmd")).toBe("command")
    expect(suggestKindOf("script", "script")).toBe("script")
    expect(suggestKindOf("gate", "script")).toBe("script")
    expect(suggestKindOf("decision", "expr")).toBe("expression")
    expect(suggestKindOf("decision", "rubric")).toBe("rubric")
    expect(suggestKindOf("human", "question")).toBe("question")
    expect(suggestKindOf("agent", "model")).toBeUndefined()
    expect(suggestKindOf("store", "op")).toBeUndefined()
  })
})

describe("SuggestRequest", () => {
  const good = { field: { type: "agent", key: "prompt" }, instruction: "review the plan", model: "claude-haiku-5-5", value: "", context }

  it("accepts a request for a current model", () => {
    expect(SuggestRequest.safeParse(good).success).toBe(true)
    expect(CLAUDE_MODELS).toContain("claude-sonnet-5-5")
  })

  it("refuses a model that isn't on the list", () => {
    expect(SuggestRequest.safeParse({ ...good, model: "gpt-5" }).error?.issues[0]?.message).toMatch(/model must be one of/)
  })

  it("refuses a field that doesn't take suggestions", () => {
    expect(SuggestRequest.safeParse({ ...good, field: { type: "agent", key: "model" } }).success).toBe(false)
  })

  it("needs an instruction when the field is empty, but not when there is a value to improve", () => {
    expect(SuggestRequest.safeParse({ ...good, instruction: " " }).success).toBe(false)
    expect(SuggestRequest.safeParse({ ...good, instruction: "", value: "Ship it" }).success).toBe(true)
  })

  it("caps the instruction and the context", () => {
    expect(SuggestRequest.safeParse({ ...good, instruction: "x".repeat(SUGGEST_LIMITS.instruction + 1) }).success).toBe(false)
    const big = { ...context, node: { ...context.node, settings: { blob: "x".repeat(SUGGEST_LIMITS.context) } } }
    expect(SuggestRequest.safeParse({ ...good, context: big }).success).toBe(false)
  })
})
