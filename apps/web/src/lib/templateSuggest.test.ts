import { describe, expect, it } from "vitest"
import { Flow, outputSchemaOf, type FlowNode, type OutputCatalog } from "@fl0/graph"
import { closesBraces, edgeReads, emptyTemplate, fieldsAt, openExpression, openTemplate, outputSchemaIn, outputValueContext, quoteName, pinnedSkills, skillQuery, suggest, undoContext } from "./templateSuggest.ts"
import { emptyFlow } from "./draft.ts"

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
      id: "plan", type: "agent", label: "Plan", prompt: "", skills: ["tdd", "fl0-done"], ...at,
      output: { type: "object", properties: { summary: { type: "string", description: "one line" }, steps: { type: "object", properties: { first: { type: "string" } } } } },
    },
    { id: "fix", type: "agent", label: "Fix", prompt: "", output: {}, ...at },
    { id: "test", type: "script", label: "Test", cmd: ["pnpm", "test"], ...at },
    { id: "post", type: "store", label: "Comment", adapter: "github", op: "comment", ...at },
    { id: "pick", type: "decision", label: "Pick", mode: "expr", expr: "true", ...at },
  ],
  edges: [
    { id: "a", from: { node: "start", port: "out" }, to: { node: "plan", port: "in" } },
    { id: "b", from: { node: "plan", port: "out" }, to: { node: "fix", port: "in" } },
    { id: "c", from: { node: "fix", port: "out" }, to: { node: "test", port: "in" } },
    { id: "d", from: { node: "test", port: "out" }, to: { node: "fix", port: "in" }, maxTraversals: 2 },
    { id: "e", from: { node: "fix", port: "out" }, to: { node: "post", port: "in" } },
    { id: "f", from: { node: "pick", port: "yes" }, to: { node: "post", port: "in" } },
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

describe("openExpression", () => {
  it.each<[string, string[]]>([
    ["", [""]],
    ["nodes.", ["nodes", ""]],
    ["$exists(nodes.pr.out", ["nodes", "pr", "out"]],
    ["nodes.a.output.n > 1 and trigger.", ["trigger", ""]],
    ["nodes.`pick-model`.", ["nodes", "pick-model", ""]],
    ["$count(nodes", ["nodes"]],
    ["nodes . plan .out", ["nodes", "plan", "out"]],
    ["nodes.plan.output.`build.info`.", ["nodes", "plan", "output", "build.info", ""]],
  ])("reads %j as the segments %j", (before, segments) => {
    expect(openExpression(before)).toEqual(segments)
  })

  it.each([`"nodes.`, `'a' & 'nodes.`, "$nodes.", "foo.nodes.", "nodes.`pick-", "nodes.plan.output.items[0].", "output."])("is outside a path in %j", before => {
    expect(openExpression(before)).toBeUndefined()
  })

  it("reads a root it is given, such as an edge's output", () => {
    expect(openExpression("output.appr", ["output"])).toEqual(["output", "appr"])
  })
})

describe("suggest by segments", () => {
  const dotted = Flow.parse({
    id: "dotted", name: "Dotted", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "build", type: "agent", label: "Build", prompt: "", output: { type: "object", properties: { "build.info": { type: "object", properties: { sha: { type: "string" } } } } }, ...at },
      { id: "ship", type: "agent", label: "Ship", prompt: "", output: {}, ...at },
    ],
    edges: [{ id: "a", from: { node: "build", port: "out" }, to: { node: "ship", port: "in" } }],
  })

  it("keeps a quoted name with a dot as one field", () => {
    expect(suggest({ flow: dotted, nodeId: "ship" }, ["nodes", "build", "output", "build.info", ""]).options.map(o => o.label)).toEqual(["sha"])
  })

  it("offers an edge's output as a root, with its source's fields", () => {
    const context = { flow: dotted, nodeId: "build", output: { schema: outputSchemaOf(dotted.nodes[0]!) } }
    expect(suggest(context, [""]).options.map(o => o.label)).toEqual(["trigger", "nodes", "run", "output"])
    expect(suggest(context, ["output", ""]).options.map(o => o.label)).toEqual(["build.info"])
    expect(suggest(context, ["output", "build.info", ""]).options.map(o => o.label)).toEqual(["sha"])
    expect(suggest({ flow: dotted, nodeId: "build" }, ["output", ""]).options).toEqual([])
  })
})

describe("quoteName", () => {
  it("backticks a name JSONata can't read bare", () => {
    expect(quoteName("plan")).toBe("plan")
    expect(quoteName("pick-model")).toBe("`pick-model`")
    expect(["and", "or", "in", "true", "false", "null", "function"].map(quoteName)).toEqual(["`and`", "`or`", "`in`", "`true`", "`false`", "`null`", "`function`"])
  })
})

describe("suggest for an edge", () => {
  it("offers only the nodes an edge's source can have run after, not another branch into its target", () => {
    expect(suggest({ flow, nodeId: "post", nodes: edgeReads(flow, "fix") }, "nodes.").options.map(o => o.label)).toEqual(["start", "plan", "fix", "test"])
    expect(suggest({ flow, nodeId: "post", nodes: edgeReads(flow, "pick") }, "nodes.").options.map(o => o.label)).toEqual(["pick"])
  })

  it("offers every node on the Run's error edge, which any of them can fail into", () => {
    expect(edgeReads(flow, "run")).toEqual(flow.nodes.map(n => n.id))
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

  it("tells each node's label and type", () => {
    expect(suggest({ flow, nodeId: "plan" }, "nodes.").options).toEqual([{ label: "start", detail: "trigger", info: "Ticket ready · trigger node", more: true }])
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
      { label: "summary", detail: "string", info: "string · one line", more: false },
      { label: "steps", detail: "object", info: "object", more: true },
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

  it("offers the run's id, branch, failure and undone", () => {
    expect(labels("plan", "run.")).toEqual(["id", "branch", "failure", "undone"])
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

describe("closesBraces", () => {
  it("closes the second {", () => {
    expect(closesBraces("Fix {", "")).toBe(true)
    expect(closesBraces("{", " and more")).toBe(true)
  })

  it.each([["Fix ", ""], ["{{", ""], ["{", "}"], ["{", "}}"]])("leaves %j|%j alone", (before, after) => {
    expect(closesBraces(before, after)).toBe(false)
  })
})

describe("emptyTemplate", () => {
  it("removes an empty {{}} or {{ }} around the cursor", () => {
    expect(emptyTemplate("Fix {{", "}} now")).toEqual({ back: 2, ahead: 2 })
    expect(emptyTemplate("Fix {{ ", " }}")).toEqual({ back: 3, ahead: 3 })
  })

  it.each([["{{run", "}}"], ["{{", "run}}"], ["{", "}"], ["{{", ""]])("leaves %j|%j to Backspace", (before, after) => {
    expect(emptyTemplate(before, after)).toBeUndefined()
  })
})

describe("skills", () => {
  it("reads a /name at the start of a line or after a space", () => {
    expect(skillQuery("/td")).toEqual({ from: 0, name: "td" })
    expect(skillQuery("Use /")).toEqual({ from: 4, name: "" })
    expect(skillQuery("a\n/fl0:tdd")).toEqual({ from: 2, name: "fl0:tdd" })
  })

  it("ignores a slash inside a word or path", () => {
    expect(skillQuery("src/lib")).toBeUndefined()
    expect(skillQuery("/td x")).toBeUndefined()
  })

  it("lists an agent node's pinned skills, and none for other nodes", () => {
    expect(pinnedSkills({ flow, nodeId: "plan" })).toEqual(["tdd", "fl0-done"])
    expect(pinnedSkills({ flow, nodeId: "test" })).toEqual([])
  })
})

describe("a subflow Node's outputs", () => {
  const parent = Flow.parse({
    id: "parent", name: "Parent", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
      { id: "review", type: "subflow", label: "Review", flow: "pr-review", ...at },
      { id: "plan", type: "agent", label: "Plan", prompt: "", output: {}, ...at },
      { id: "done", type: "end", label: "Done", ...at },
    ],
    edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "review", port: "in" } }, { id: "b", from: { node: "review", port: "out" }, to: { node: "plan", port: "in" } }, { id: "c", from: { node: "plan", port: "out" }, to: { node: "done", port: "in" } }],
  })
  const subflowOutputs = { "pr-review": [{ key: "approved", type: "boolean" as const, value: "{{trigger.x}}", description: "Merged" }, { key: "notes", type: "string" as const, value: "" }] }
  const context = { flow: parent, nodeId: "done", subflowOutputs }

  it("offers them after nodes.<id>.output., with their types", () => {
    const { options } = suggest(context, "nodes.review.output.")
    expect(options.map(o => [o.label, o.detail])).toEqual([["approved", "boolean"], ["notes", "string"]])
    expect(options[0]!.info).toBe("boolean · Merged")
    expect(suggest(context, "nodes.review.").options[0]).toMatchObject({ label: "output", detail: "object", more: true })
  })

  it("offers them after output. on an Edge from the subflow Node", () => {
    const source = parent.nodes[1]!
    const options = suggest({ ...context, output: { schema: outputSchemaIn(context, source) } }, "output.").options
    expect(options.map(o => o.label)).toEqual(["approved", "notes"])
  })

  it("offers none of them for another node", () => {
    expect(suggest(context, "nodes.plan.output.").options.map(o => o.label)).not.toContain("approved")
    expect(outputSchemaIn(context, parent.nodes[2]!)).toEqual(outputSchemaOf(parent.nodes[2]!))
  })

  const declared = { type: "object", properties: { approved: { type: "boolean", description: "Merged" }, notes: { type: "string" } } }
  const withNode = (extra: object) => {
    const node = { ...parent.nodes[1]!, ...extra } as FlowNode
    const flow = { ...parent, nodes: parent.nodes.map(n => (n.id === "review" ? node : n)) } as Flow

    return { node, context: { ...context, flow } }
  }

  it("is its declared outputs without each", () => {
    expect(outputSchemaIn(context, parent.nodes[1]!)).toEqual(declared)
  })

  it("with each, is a list of child results, so output. offers none of the declared keys", () => {
    const { node, context: ctx } = withNode({ each: "trigger.prs" })
    const schema = outputSchemaIn(ctx, node)
    expect(schema).toMatchObject({ type: "array", items: { type: "object", properties: { runId: { type: "string" }, status: { type: "string" }, output: declared } } })
    // Without toleratedFailures every child succeeded, so no entry has a failure.
    expect(Object.keys((schema!.items as { properties: object }).properties)).toEqual(["runId", "status", "output"])
    expect(suggest(ctx, "nodes.review.output.").options.map(o => o.label)).not.toContain("approved")
    expect(suggest({ ...ctx, output: { schema } }, "output.").options.map(o => o.label)).not.toContain("approved")
  })

  it("with each and toleratedFailures, offers items, failed and succeeded after output.", () => {
    const { node, context: ctx } = withNode({ each: "trigger.prs", toleratedFailures: 1 })
    const schema = outputSchemaIn(ctx, node)
    expect(schema).toMatchObject({ type: "object", properties: { items: { type: "array", items: { properties: { output: declared } } }, failed: { type: "number" }, succeeded: { type: "number" } } })
    expect(schema).toMatchObject({ properties: { items: { items: { properties: { failure: { type: "string" } } } } } })
    expect(suggest(ctx, "nodes.review.output.").options.map(o => o.label)).toEqual(["items", "failed", "succeeded"])
    expect(suggest({ ...ctx, output: { schema } }, "output.").options.map(o => o.label)).toEqual(["items", "failed", "succeeded"])
  })
})

describe("a Subflow output's value", () => {
  it("reads every Node of the Flow, and their output fields, as the Run has finished", () => {
    const context = outputValueContext(flow, catalog, {})
    expect(suggest(context, "nodes.").options.map(o => o.label)).toEqual(flow.nodes.map(n => n.id))
    expect(suggest(context, "nodes.plan.output.").options.map(o => o.label)).toEqual(["summary", "steps"])
  })
})

describe("an undo's suggestions", () => {
  const flow = {
    ...emptyFlow(),
    nodes: [
      { id: "start", type: "trigger", label: "Start", x: 0, y: 0, join: "any", source: "manual" },
      { id: "pr", type: "store", label: "PR", x: 0, y: 0, join: "any", adapter: "github", op: "open", args: {} },
      { id: "later", type: "script", label: "Later", x: 0, y: 0, join: "any", cmd: ["true"], timeoutSec: 60 },
    ],
    edges: [
      { id: "a", from: { node: "start", port: "out" }, to: { node: "pr", port: "in" } },
      { id: "b", from: { node: "pr", port: "out" }, to: { node: "later", port: "in" } },
    ],
  } as Flow

  it("offer the Node's own output beside those upstream, and not those after it", () => {
    expect(suggest(undoContext({ flow, nodeId: "pr" }), "nodes.").options.map(o => o.label)).toEqual(["start", "pr"])
    expect(suggest({ flow, nodeId: "pr" }, "nodes.").options.map(o => o.label)).toEqual(["start"])
  })

  it("offer run.undone", () => {
    expect(suggest({ flow, nodeId: "pr" }, "run.").options.map(o => o.label)).toContain("undone")
  })
})
