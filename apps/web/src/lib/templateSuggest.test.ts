import { describe, expect, it } from "vitest"
import { Flow, type OutputCatalog } from "@fl0/graph"
import { fieldsAt, openTemplate, suggest } from "./templateSuggest.ts"

const at = { x: 0, y: 0 }

// start → plan → fix ⇄ test, plus a comment store after fix and a decision nothing leads to.
const flow = Flow.parse({
  id: "suggest",
  name: "Suggest",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", label: "Ticket ready", source: "adapter", adapter: "itsaplan", event: "issueReady", ...at },
    {
      id: "plan", type: "agent", label: "Plan", prompt: "", ...at,
      output: { type: "object", properties: { summary: { type: "string", description: "one line" }, steps: { type: "object", properties: { first: { type: "string" } } } } },
    },
    { id: "fix", type: "agent", label: "Fix", prompt: "", output: {}, ...at },
    { id: "test", type: "script", label: "Test", cmd: ["pnpm", "test"], ...at },
    { id: "post", type: "store", label: "Comment", adapter: "github", op: "comment", ...at },
    { id: "pick", type: "decision", label: "Pick", mode: "expr", expr: "true", ...at },
  ],
  edges: [
    { id: "a", from: "start", to: "plan" },
    { id: "b", from: "plan", to: "fix" },
    { id: "c", from: "fix", to: "test" },
    { id: "d", from: "test", to: "fix", maxTraversals: 2 },
    { id: "e", from: "fix", to: "post" },
    { id: "f", from: "pick", to: "post" },
  ],
})

const catalog: OutputCatalog = {
  github: { ops: { comment: { type: "object", properties: { id: { type: "integer" }, url: { type: "string" } } } }, triggers: {} },
  itsaplan: {
    ops: {},
    triggers: { issueReady: { type: "object", properties: { issue: { anyOf: [{ type: "object", properties: { key: { type: "string" } } }, { type: "null" }] } } } },
  },
}

const labels = (nodeId: string, path: string) => suggest({ flow, nodeId, catalog }, path).options.map(o => o.label)

describe("openTemplate", () => {
  it.each([
    ["Fix {{", ""],
    ["Fix {{ nodes.pl", "nodes.pl"],
    ["{{run.id}} and {{trigger.", "trigger."],
  ])("reads %j as the path %j", (before, path) => {
    expect(openTemplate(before)).toBe(path)
  })

  it.each(["Fix it", "{{run.id}} done", "{{ a b", "{{nodes.x}"])("is outside a template in %j", before => {
    expect(openTemplate(before)).toBeUndefined()
  })
})

describe("suggest", () => {
  it("offers trigger, nodes and run inside {{", () => {
    expect(labels("fix", "")).toEqual(["trigger", "nodes", "run"])
    expect(suggest({ flow, nodeId: "fix" }, "no").from).toBe(0)
  })

  it("offers the nodes upstream after nodes., replacing what follows the dot", () => {
    expect(labels("plan", "nodes.")).toEqual(["start"])
    expect(suggest({ flow, nodeId: "plan" }, "nodes.st").from).toBe(6)
  })

  it("offers later nodes of a loop, and the node itself when it loops", () => {
    expect(labels("fix", "nodes.")).toEqual(["start", "plan", "fix", "test"])
  })

  it("leaves out nodes that can't have run first", () => {
    expect(labels("plan", "nodes.")).not.toContain("plan")
    expect(labels("test", "nodes.")).not.toContain("pick")
  })

  it("offers output under a node, then the agent's output schema fields", () => {
    expect(labels("fix", "nodes.plan.")).toEqual(["output"])
    expect(suggest({ flow, nodeId: "fix", catalog }, "nodes.plan.output.").options).toEqual([
      { label: "summary", detail: "string", info: "one line", more: false },
      { label: "steps", detail: "object", info: undefined, more: true },
    ])
    expect(labels("fix", "nodes.plan.output.steps.")).toEqual(["first"])
  })

  it("offers a script's command result and a store's op output", () => {
    expect(labels("fix", "nodes.test.output.")).toEqual(["exitCode", "stdout", "durationMs"])
    expect(labels("fix", "nodes.post.output.")).toEqual(["id", "url"])
  })

  it("marks output as a leaf when its fields aren't known", () => {
    expect(suggest({ flow, nodeId: "post" }, "nodes.pick.").options).toEqual([{ label: "output", detail: undefined, info: "What Pick finished with", more: false }])
    expect(labels("post", "nodes.pick.output.")).toEqual([])
    expect(suggest({ flow, nodeId: "fix" }, "nodes.post.output.").options).toEqual([])
  })

  it("offers the trigger payload's fields, through a nullable member", () => {
    expect(labels("plan", "trigger.")).toEqual(["issue"])
    expect(labels("plan", "trigger.issue.")).toEqual(["key"])
  })

  it("offers the run's id, branch and failure", () => {
    expect(labels("plan", "run.")).toEqual(["id", "branch", "failure"])
    expect(labels("plan", "run.failure.")).toEqual(["reason", "kind"])
  })

  it("offers nothing under an unknown root or node", () => {
    expect(labels("fix", "issue.")).toEqual([])
    expect(labels("fix", "nodes.nope.")).toEqual([])
  })
})

describe("fieldsAt", () => {
  it("is empty where the schema has no object", () => {
    expect(fieldsAt(undefined, [])).toEqual([])
    expect(fieldsAt({ type: "string" }, [])).toEqual([])
    expect(fieldsAt({ type: "object", properties: {} }, ["missing"])).toEqual([])
  })
})
