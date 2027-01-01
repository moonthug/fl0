import { describe, expect, it } from "vitest"
import { COMMAND_OUTPUT, isKnownRef, outputSchemaOf, upstreamOf, type OutputCatalog } from "./references.ts"
import { Flow } from "./schema.ts"
import { templateSpans } from "./templates.ts"

const at = { x: 0, y: 0 }
const schema = { type: "object", properties: { summary: { type: "string" } } }

// start → plan → fix → test, test loops back to fix; side hangs off plan and never reaches fix.
const flow = Flow.parse({
  id: "refs",
  name: "Refs",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "adapter", adapter: "plan", event: "ready", ...at },
    { id: "plan", type: "agent", label: "Plan", prompt: "", output: schema, ...at },
    { id: "fix", type: "agent", label: "Fix", prompt: "", output: {}, ...at },
    { id: "test", type: "gate", label: "Test", cmd: ["pnpm", "test"], ...at },
    { id: "side", type: "store", label: "Side", adapter: "github", op: "comment", ...at },
    { id: "pick", type: "decision", label: "Pick", mode: "expr", expr: "true", ...at },
  ],
  edges: [
    { id: "a", from: { node: "start", port: "out" }, to: { node: "plan", port: "in" } },
    { id: "b", from: { node: "plan", port: "out" }, to: { node: "fix", port: "in" } },
    { id: "c", from: { node: "fix", port: "out" }, to: { node: "test", port: "in" } },
    { id: "d", from: { node: "test", port: "pass" }, to: { node: "fix", port: "in" }, maxTraversals: 3 },
    { id: "e", from: { node: "plan", port: "out" }, to: { node: "side", port: "in" } },
  ],
})

const ids = (nodes: { id: string }[]) => nodes.map(n => n.id)

describe("upstreamOf", () => {
  it("lists the nodes reachable backwards along edges", () => {
    expect(ids(upstreamOf(flow, "plan"))).toEqual(["start"])
    expect(ids(upstreamOf(flow, "side"))).toEqual(["start", "plan"])
  })

  it("includes later nodes of a loop, and the node itself when it loops", () => {
    expect(ids(upstreamOf(flow, "fix"))).toEqual(["start", "plan", "fix", "test"])
  })

  it("never includes a node that doesn't loop back to itself", () => {
    expect(ids(upstreamOf(flow, "side"))).not.toContain("side")
  })

  it("is empty for a trigger and for a node nothing leads to", () => {
    expect(upstreamOf(flow, "start")).toEqual([])
    expect(upstreamOf(flow, "pick")).toEqual([])
  })
})

describe("outputSchemaOf", () => {
  const node = (id: string) => flow.nodes.find(n => n.id === id)!
  const catalog: OutputCatalog = {
    github: { ops: { comment: { type: "object", properties: { id: { type: "integer" }, url: { type: "string" } } } }, triggers: {} },
    plan: { ops: {}, triggers: { ready: { type: "object", properties: { issue: { type: "object" } } } } },
  }

  it("is an agent's own output schema", () => {
    expect(outputSchemaOf(node("plan"))).toEqual(schema)
  })

  it("is the command result for scripts and gates", () => {
    expect(outputSchemaOf(node("test"))).toBe(COMMAND_OUTPUT)
  })

  it("is the adapter op's output for a store node, and its payload for an adapter trigger", () => {
    expect(outputSchemaOf(node("side"), catalog)).toBe(catalog.github!.ops.comment)
    expect(outputSchemaOf(node("start"), catalog)).toBe(catalog.plan!.triggers.ready)
  })

  it("is unknown for a store without its adapter and for a decision", () => {
    expect(outputSchemaOf(node("side"))).toBeUndefined()
    expect(outputSchemaOf(node("pick"))).toBeUndefined()
  })
})

describe("isKnownRef", () => {
  const known = new Set(["plan"])

  it.each(["trigger.issue.key", "run.id", "nodes.plan.output.summary"])("accepts %s", ref => {
    expect(isKnownRef(ref, known)).toBe(true)
  })

  it.each(["nodes.nope.output", "nodes", "issue.key", ""])("rejects %j", ref => {
    expect(isKnownRef(ref, known)).toBe(false)
  })
})

describe("templateSpans", () => {
  it("finds each {{…}} with its trimmed path", () => {
    expect(templateSpans("Fix {{ trigger.key }} then {{nodes.plan.output}}")).toEqual([
      { from: 4, to: 21, ref: "trigger.key" },
      { from: 27, to: 48, ref: "nodes.plan.output" },
    ])
  })
})
