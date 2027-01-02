import { describe as group, expect, it } from "vitest"
import { Node, validateFlow, type Flow, type FlowNode } from "@fl0/graph"
import {
  checkFlowId, checkId, CLAUDE_MODELS, describe, descriptionOf, type Schema, edgeFields, flowFields, flowIssues, issuesFor, labelOf, newRetry, nodeFields, readField, RETRY_KINDS, sameRaw, shapeOf, shownFields, toRaw, type Field,
} from "./schemaForm.ts"

const field = <F extends Field>(fields: F[], key: string) => fields.find(f => f.key === key)!
const agent = nodeFields("agent")

group("nodeFields", () => {
  it("gives every node type a field for each of its keys but the type", () => {
    for (const schema of Node.options) {
      const keys = nodeFields(schema.shape.type.value).map(f => f.key).sort()
      expect(keys).toEqual(Object.keys(schema.shape).filter(k => k !== "type").sort())
    }
  })

  it("puts label and id first and the shared layout fields last", () => {
    const keys = agent.map(f => f.key)
    expect(keys.slice(0, 2)).toEqual(["label", "id"])
    expect(keys.slice(-3)).toEqual(["join", "x", "y"])
  })

  it("picks a widget from the schema", () => {
    expect(field(agent, "prompt").kind).toBe("template")
    expect(field(nodeFields("human"), "question").kind).toBe("template")
    expect(field(nodeFields("human"), "channels").kind).toBe("channels")
    expect(field(agent, "label").kind).toBe("text")
    expect(field(agent, "skills").kind).toBe("list")
    expect(field(agent, "output").kind).toBe("json")
    expect(field(agent, "retry")).toMatchObject({ kind: "retry", optional: true })
    for (const type of ["script", "gate", "store"] as const) expect(field(nodeFields(type), "retry").kind).toBe("retry")
    expect(nodeFields("decision").some(f => f.key === "retry")).toBe(false)
  })

  it("edits a human node's answer options as JSON checked against their schema", () => {
    const options = field(nodeFields("human"), "options")
    expect(options).toMatchObject({ kind: "json", optional: true, placeholder: expect.stringContaining('"choice"') })
    expect(readField(options, '{"kind":"choice","choices":["yes","no"]}')).toEqual({ ok: true, value: { kind: "choice", choices: ["yes", "no"] } })
    expect(readField(options, "")).toEqual({ ok: true, value: undefined })
    expect(readField(options, '{"kind":"choice","choices":[]}').ok).toBe(false)
  })

  it("offers each node type's failure kinds to retry on, and a new retry that its schema accepts", () => {
    expect(field(agent, "retry").options).toEqual(["agent:error_during_execution", "agent:error_max_turns", "agent:error_max_budget_usd"])
    expect(field(nodeFields("script"), "retry").options).toEqual(["script"])
    expect(field(nodeFields("gate"), "retry").options).toEqual(["script"])
    expect(field(nodeFields("store"), "retry").options).toEqual(["adapter"])
    for (const type of ["agent", "script", "gate", "store"] as const) {
      const retry = field(nodeFields(type), "retry")
      expect(readField(retry, JSON.stringify(newRetry(RETRY_KINDS[type]!)))).toMatchObject({ ok: true, value: { maxAttempts: 3, on: RETRY_KINDS[type] } })
    }
    expect(Object.keys(shapeOf(field(agent, "retry").schema))).toEqual(["maxAttempts", "intervalSec", "backoffRate", "maxDelaySec", "on"])
  })

  it("picks the model from the current Claude models and the tools from tick boxes", () => {
    expect(field(agent, "model")).toMatchObject({ kind: "model", optional: true, options: CLAUDE_MODELS })
    expect(field(agent, "tools").kind).toBe("tools")
    expect(field(agent, "tools").options).toEqual(expect.arrayContaining(["Read", "Edit", "Write", "Bash", "Skill", "WebFetch", "Agent"]))
    expect(readField(field(agent, "model"), "{{trigger.model}}")).toEqual({ ok: true, value: "{{trigger.model}}" })
    expect(readField(field(agent, "tools"), toRaw(field(agent, "tools"), ["Read", "mcp__x__y"]))).toEqual({ ok: true, value: ["Read", "mcp__x__y"] })
  })

  it("picks the rest of the widgets from the schema", () => {
    expect(field(agent, "session")).toMatchObject({ kind: "enum", options: ["fresh", "resume"], optional: false })
    expect(field(agent, "maxTurns")).toMatchObject({ kind: "number", integer: true })
    expect(field(agent, "budgetUsd")).toMatchObject({ kind: "number", integer: false })
    expect(field(nodeFields("trigger"), "config").kind).toBe("map")
    expect(field(nodeFields("store"), "args").kind).toBe("map")
    expect(field(nodeFields("decision"), "rubric").kind).toBe("template")
    expect(field(nodeFields("decision"), "expr").kind).toBe("expression")
    expect(field(nodeFields("subflow"), "each").kind).toBe("expression")
    expect(field(nodeFields("subflow"), "concurrency")).toMatchObject({ kind: "number", integer: true })
    expect(field(nodeFields("script"), "cmd").kind).toBe("list")
  })
})

group("edgeFields", () => {
  it("covers when, maxTraversals and label, leaving the port to the handle it was drawn from", () => {
    const edge = edgeFields()
    expect(edge.map(f => f.key)).toEqual(["label", "id", "from", "to", "when", "maxTraversals"])
    expect(field(edge, "when").kind).toBe("expression")
    expect(field(edge, "maxTraversals")).toMatchObject({ kind: "number", integer: true, optional: true })
  })
})

group("readField", () => {
  it("flags invalid values with the schema's own message", () => {
    expect(readField(field(agent, "maxTurns"), "1.5")).toEqual({ ok: false, error: "Invalid input: expected int, received number" })
    expect(readField(field(agent, "budgetUsd"), "-1")).toEqual({ ok: false, error: "Too small: expected number to be >0" })
    expect(readField(field(agent, "id"), "Bad Id")).toMatchObject({ ok: false, error: expect.stringContaining("starting with a letter") })
    expect(readField(field(nodeFields("script"), "cmd"), [])).toMatchObject({ ok: false, error: expect.stringContaining(">=1 items") })
  })

  it("names the key that is wrong inside a JSON value", () => {
    const retry = field(agent, "retry")
    expect(readField(retry, '{"maxAttempts": 3, "intervalSec": -1, "backoffRate": 2}')).toEqual({ ok: false, error: "intervalSec: Too small: expected number to be >=0" })
    expect(readField(retry, '{"maxAttempts": 0}')).toEqual({ ok: false, error: "maxAttempts: Too small: expected number to be >=1" })
  })

  it("does not read text as a number", () => {
    expect(readField(field(agent, "budgetUsd"), "abc")).toMatchObject({ ok: false, error: expect.stringContaining("expected number") })
  })

  it("reads numbers", () => {
    expect(readField(field(agent, "budgetUsd"), " 2.5 ")).toEqual({ ok: true, value: 2.5 })
  })

  it("unsets an optional field left empty", () => {
    expect(readField(field(agent, "model"), "")).toEqual({ ok: true, value: undefined })
    expect(readField(field(edgeFields(), "maxTraversals"), "")).toEqual({ ok: true, value: undefined })
  })

  it("keeps an empty required string, which the schema allows", () => {
    expect(readField(field(agent, "prompt"), "")).toEqual({ ok: true, value: "" })
  })

  it("rejects a required number left empty", () => {
    expect(readField(field(nodeFields("human"), "timeoutMin"), "")).toMatchObject({ ok: false })
  })

  it("parses JSON and reports a parse error", () => {
    expect(readField(field(agent, "output"), '{"type":"object"}')).toEqual({ ok: true, value: { type: "object" } })
    expect(readField(field(agent, "output"), "{")).toMatchObject({ ok: false, error: expect.stringMatching(/^not valid JSON/) })
    expect(readField(field(agent, "output"), "[1]")).toMatchObject({ ok: false, error: expect.stringContaining("expected record") })
  })

  it("turns map rows into a record, flagging blank and repeated keys", () => {
    const config = field(nodeFields("trigger"), "config")
    expect(readField(config, [["label", "ready"]])).toEqual({ ok: true, value: { label: "ready" } })
    expect(readField(config, [["", "x"]])).toEqual({ ok: false, error: "every entry needs a key" })
    expect(readField(config, [["a", "1"], ["a", "2"]])).toEqual({ ok: false, error: 'duplicate key "a"' })
  })

  it("rejects an enum value outside the options", () => {
    expect(readField(field(agent, "session"), "sometimes")).toMatchObject({ ok: false, error: expect.stringContaining("Invalid option") })
  })
})

group("toRaw", () => {
  it("round-trips through readField", () => {
    const cases: [Field, unknown][] = [
      [field(agent, "maxTurns"), 60],
      [field(agent, "skills"), ["tdd"]],
      [field(agent, "output"), { type: "object" }],
      [field(nodeFields("store"), "args"), { id: "1" }],
      [field(agent, "model"), undefined],
      [field(agent, "retry"), { maxAttempts: 3, intervalSec: 5, backoffRate: 2, maxDelaySec: 300, on: ["adapter"] }],
      [field(agent, "retry"), undefined],
    ]
    for (const [f, value] of cases) expect(readField(f, toRaw(f, value))).toEqual({ ok: true, value })
  })

  it("lets typing keep text that reads as the same number", () => {
    const f = field(agent, "budgetUsd")
    const read = readField(f, "1.")
    expect(read).toEqual({ ok: true, value: 1 })
    expect(sameRaw(toRaw(f, 1), "1.")).toBe(false)
  })
})

const flow: Flow = {
  id: "f",
  name: "F",
  version: 1,
  policy: { budgetUsd: 1, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] },
  workspace: { type: "shared" },
  nodes: [
    { id: "start", label: "Start", x: 0, y: 0, join: "any", type: "trigger", source: "manual", config: {} },
    { id: "end", label: "End", x: 100, y: 0, join: "any", type: "script", cmd: ["true"], timeoutSec: 600 },
  ],
  edges: [{ id: "e1", from: { node: "start", port: "out" }, to: { node: "end", port: "in" }, when: "output.(" }],
}

group("checkId", () => {
  it("flags an id another item has, but not the item's own", () => {
    expect(checkId("node", "end", "start", flow)).toBe('another node already has the id "end"')
    expect(checkId("node", "start", "start", flow)).toBeUndefined()
    expect(checkId("edge", "e2", "e1", flow)).toBeUndefined()
  })
})

group("issuesFor", () => {
  it("files Flow-wide issues under the field they name", () => {
    const result = validateFlow(flow)
    if (result.ok) throw new Error("expected issues")
    const issues = issuesFor(result.issues, "edges", flow.edges[0]!, 0)
    expect(issues.get("when")?.[0]).toMatch(/^invalid JSONata/)
    expect(issuesFor(result.issues, "nodes", flow.nodes[0]!, 0).size).toBe(0)
  })

  it("matches schema issues, which name the item by index", () => {
    const issues = issuesFor([{ path: "nodes.1.cmd", message: "too small" }], "nodes", flow.nodes[1]!, 1)
    expect(issues.get("cmd")).toEqual(["too small"])
  })
})

group("labelOf", () => {
  it("names fields for people", () => {
    expect(labelOf("maxTraversals")).toBe("Max traversals")
    expect(labelOf("budgetUsd")).toBe("Budget (USD)")
  })
})

group("flowFields", () => {
  it("lists the Flow's id, name, policy and workspace, built from the schema", () => {
    const fields = flowFields({ type: "shared" })
    expect(fields.map(f => [f.group, f.key, f.kind])).toEqual([
      ["flow", "id", "text"],
      ["flow", "name", "text"],
      ["flow", "runTitle", "template"],
      ["policy", "budgetUsd", "number"],
      ["policy", "maxAgents", "number"],
      ["policy", "maxRuns", "number"],
      ["policy", "guard", "list"],
      ["policy", "protect", "list"],
      ["policy", "undoOnFailure", "toggle"],
      ["workspace", "workspace", "enum"],
    ])
  })

  it("offers the agent cap as Agents at once, with its help, and refuses less than one", () => {
    const cap = field(flowFields({ type: "shared" }), "maxAgents")
    expect(labelOf(cap.key)).toBe("Agents at once")
    expect(cap.description).toContain("agent nodes a run has going at once")
    expect(readField(cap, "3")).toEqual({ ok: true, value: 3 })
    expect(readField(cap, "0")).toMatchObject({ ok: false })
  })

  it("offers a parent's workspace, labelled as such, with no branch", () => {
    const fields = flowFields({ type: "inherit" })
    const type = field(fields, "workspace")
    expect(type.options).toEqual(["shared", "worktree", "inherit"])
    expect(type.optionLabels?.inherit).toBe("⇡ parent's")
    expect(readField(type, "inherit")).toEqual({ ok: true, value: "inherit" })
    expect(fields.some(f => f.key === "branch")).toBe(false)
  })

  it("adds the branch for a worktree", () => {
    const branch = field(flowFields({ type: "worktree", branch: "x" }), "branch")
    expect(branch.group).toBe("workspace")
    expect(readField(branch, "")).toMatchObject({ ok: false })
    expect(readField(branch, "run/{{run.id}}")).toEqual({ ok: true, value: "run/{{run.id}}" })
  })

  it("adds the base for a worktree, which may be left out", () => {
    const base = field(flowFields({ type: "worktree", branch: "x" }), "base")
    expect([base.group, base.optional, base.templated]).toEqual(["workspace", true, true])
    expect(readField(base, "")).toEqual({ ok: true, value: undefined })
    expect(readField(base, "{{trigger.stacksOn.branch}}")).toEqual({ ok: true, value: "{{trigger.stacksOn.branch}}" })
  })

  it("flags a bad id and a non-positive budget as they are typed", () => {
    const fields = flowFields({ type: "shared" })
    expect(readField(field(fields, "id"), "Bad Id")).toMatchObject({ ok: false })
    expect(readField(field(fields, "id"), "ticket-to-pr")).toEqual({ ok: true, value: "ticket-to-pr" })
    expect(readField(field(fields, "budgetUsd"), "0")).toMatchObject({ ok: false })
    expect(readField(field(fields, "budgetUsd"), "2.5")).toEqual({ ok: true, value: 2.5 })
    expect(readField(field(fields, "workspace"), "cloud")).toMatchObject({ ok: false })
  })
})

group("checkFlowId", () => {
  it("refuses an id a saved Flow has", () => {
    expect(checkFlowId("demo", "new-flow", false, ["demo"])).toMatch(/already has the id "demo"/)
    expect(checkFlowId("mine", "new-flow", false, ["demo"])).toBeUndefined()
  })

  it("lets a saved Flow keep its own id", () => {
    expect(checkFlowId("demo", "demo", true, ["demo"])).toBeUndefined()
  })
})

group("flowIssues", () => {
  it("puts a bad guard regex on the guard field and a branch ref on the branch", () => {
    const bad = { ...flow, policy: { budgetUsd: 1, guard: ["ok", "("], protect: [] }, workspace: { type: "worktree", branch: "{{nope.x}}" } }
    const result = validateFlow(bad)
    expect(result.ok).toBe(false)
    const issues = flowIssues(result.ok ? [] : result.issues)
    expect(issues.get("guard")?.[0]).toMatch(/not a valid regex/)
    expect(issues.get("branch")?.[0]).toMatch(/a branch can only use/)
  })
})

group("descriptions", () => {
  // Shaped as zod's schemas are where describe() reads them, since the web app doesn't depend on zod.
  const ok = () => ({ success: true as const })
  const leaf = (type: string, description?: string): Schema => ({ def: { type }, description, safeParse: ok }) as Schema
  const wrap = (type: "optional" | "default", inner: Schema, description?: string): Schema => ({ def: { type, innerType: inner }, description, safeParse: ok }) as Schema

  it("reads .describe() off the outermost schema, falling back to the ones inside", () => {
    expect(descriptionOf(wrap("optional", leaf("string"), "outer"))).toBe("outer")
    expect(descriptionOf(wrap("optional", leaf("string", "inner")))).toBe("inner")
    expect(descriptionOf(wrap("optional", leaf("string", "inner"), "outer"))).toBe("outer")
    expect(descriptionOf(wrap("default", leaf("number", "n")))).toBe("n")
    expect(descriptionOf(leaf("string"))).toBeUndefined()
    expect(describe("x", wrap("optional", leaf("string", "what x is")))).toMatchObject({ kind: "text", optional: true, description: "what x is" })
  })
})

group("shownFields", () => {
  const keys = (node: Flow["nodes"][number], issues = new Map<string, string[]>()) => shownFields(node, nodeFields(node.type), issues).map(f => f.key)
  const trigger = (source: "manual" | "cron" | "adapter") =>
    ({ id: "t", label: "T", x: 0, y: 0, join: "any", type: "trigger", source, cron: "0 * * * *", adapter: "github", event: "pr.comment", config: {} }) as Flow["nodes"][number]

  it("shows a trigger's cron and catchupMin only for a cron source, and its adapter, event and config only for an adapter source", () => {
    expect(keys(trigger("cron"))).toContain("cron")
    expect(keys(trigger("cron"))).toContain("catchupMin")
    expect(keys(trigger("adapter"))).not.toContain("catchupMin")
    expect(keys(trigger("manual"))).not.toContain("catchupMin")
    expect(keys(trigger("cron"))).not.toContain("adapter")
    expect(keys(trigger("adapter"))).toEqual(expect.arrayContaining(["adapter", "event", "config"]))
    expect(keys(trigger("adapter"))).not.toContain("cron")
    expect(keys(trigger("manual"))).not.toEqual(expect.arrayContaining(["cron"]))
    expect(keys(trigger("manual")).filter(k => ["cron", "adapter", "event", "config"].includes(k))).toEqual([])
  })

  it("shows a trigger's overlap, as a choice of its three values, for the triggers fl0 watch starts runs from", () => {
    expect(keys(trigger("cron"))).toContain("overlap")
    expect(keys(trigger("adapter"))).toContain("overlap")
    expect(keys(trigger("manual"))).not.toContain("overlap")
    expect(nodeFields("trigger").find(f => f.key === "overlap")).toMatchObject({ kind: "enum", optional: true, options: ["skip", "queueLatest", "cancelRunning"] })
  })

  it("shows a decision's expression in expr mode and its rubric in judge mode", () => {
    const decision = (mode: "expr" | "judge") => ({ id: "d", label: "D", x: 0, y: 0, join: "any", type: "decision", mode }) as Flow["nodes"][number]
    expect(keys(decision("expr"))).toContain("expr")
    expect(keys(decision("expr"))).not.toContain("rubric")
    expect(keys(decision("judge"))).toContain("rubric")
    expect(keys(decision("judge"))).not.toContain("expr")
  })

  it("still shows a hidden field that validation flags, so its issue can be fixed", () => {
    expect(keys(trigger("manual"), new Map([["cron", ["bad cron"]]]))).toContain("cron")
  })
})

group("a subflow's each fields", () => {
  it("shows concurrency and toleratedFailures right under each, and only once each is set", () => {
    const fields = nodeFields("subflow")
    const keys = (node: Record<string, unknown>) => shownFields({ id: "s", type: "subflow", label: "S", flow: "child", x: 0, y: 0, join: "any", ...node } as FlowNode, fields, new Map()).map(f => f.key)

    expect(keys({ each: "trigger.items" }).join(" ")).toContain("each concurrency toleratedFailures")
    expect(keys({})).not.toContain("concurrency")
    expect(keys({})).not.toContain("toleratedFailures")
  })
})
