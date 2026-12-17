import { describe as group, expect, it } from "vitest"
import { Node, validateFlow, type Flow } from "@fl0/graph"
import { checkFlowId, checkId, edgeFields, flowFields, flowIssues, issuesFor, labelOf, nodeFields, readField, sameRaw, toRaw, type Field } from "./schemaForm.ts"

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
    expect(field(agent, "retry")).toMatchObject({ kind: "json", optional: true })
    for (const type of ["script", "gate", "store"] as const) expect(field(nodeFields(type), "retry").kind).toBe("json")
    expect(nodeFields("decision").some(f => f.key === "retry")).toBe(false)
  })

  it("edits a human node's answer options as JSON checked against their schema", () => {
    const options = field(nodeFields("human"), "options")
    expect(options).toMatchObject({ kind: "json", optional: true, placeholder: expect.stringContaining('"choice"') })
    expect(readField(options, '{"kind":"choice","choices":["yes","no"]}')).toEqual({ ok: true, value: { kind: "choice", choices: ["yes", "no"] } })
    expect(readField(options, "")).toEqual({ ok: true, value: undefined })
    expect(readField(options, '{"kind":"choice","choices":[]}').ok).toBe(false)
  })

  it("shows retry's keys and defaults, and the failure kinds each node type can retry on", () => {
    const retry = field(agent, "retry")
    expect(JSON.parse(retry.placeholder!)).toEqual({ maxAttempts: 3, intervalSec: 5, backoffRate: 2, maxDelaySec: 300, on: ["agent:error_during_execution"] })
    expect(readField(retry, retry.placeholder!)).toMatchObject({ ok: true })
    expect(retry.help).toMatch(/counts the first/)
    expect(retry.help).toContain("agent:error_during_execution")
    expect(retry.help).toContain("agent:error_max_turns")
    expect(field(nodeFields("script"), "retry").help).toContain("script")
    expect(field(nodeFields("gate"), "retry").help).toContain("script")
    expect(field(nodeFields("store"), "retry").help).toContain("adapter")
    expect(field(nodeFields("store"), "retry").help).toContain("Kinds here: adapter.")
    expect(retry.help).toContain("multiplied by backoffRate")
    // Each type's example retries a kind that type can fail with.
    expect(JSON.parse(field(nodeFields("script"), "retry").placeholder!).on).toEqual(["script"])
    expect(JSON.parse(field(nodeFields("gate"), "retry").placeholder!).on).toEqual(["script"])
    expect(JSON.parse(field(nodeFields("store"), "retry").placeholder!).on).toEqual(["adapter"])
    expect(field(agent, "session")).toMatchObject({ kind: "enum", options: ["fresh", "resume"], optional: false })
    expect(field(agent, "maxTurns")).toMatchObject({ kind: "number", integer: true })
    expect(field(agent, "budgetUsd")).toMatchObject({ kind: "number", integer: false })
    expect(field(agent, "model")).toMatchObject({ kind: "text", optional: true })
    expect(field(nodeFields("trigger"), "config").kind).toBe("map")
    expect(field(nodeFields("store"), "args").kind).toBe("map")
    expect(field(nodeFields("decision"), "rubric").kind).toBe("textarea")
    expect(field(nodeFields("script"), "cmd").kind).toBe("list")
  })
})

group("edgeFields", () => {
  it("covers when, maxTraversals and label, leaving the port to the handle it was drawn from", () => {
    const edge = edgeFields()
    expect(edge.map(f => f.key)).toEqual(["label", "id", "from", "to", "when", "maxTraversals"])
    expect(field(edge, "when").kind).toBe("textarea")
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
  policy: { budgetUsd: 1, minNodeUsd: 1, guard: [], protect: [] },
  workspace: { type: "shared" },
  nodes: [
    { id: "start", label: "Start", x: 0, y: 0, join: "any", type: "trigger", source: "manual", config: {} },
    { id: "end", label: "End", x: 100, y: 0, join: "any", type: "script", cmd: ["true"], timeoutSec: 600 },
  ],
  edges: [{ id: "e1", from: "start", to: "end", when: "output.(" }],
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
      ["policy", "budgetUsd", "number"],
      ["policy", "guard", "list"],
      ["policy", "protect", "list"],
      ["workspace", "workspace", "enum"],
    ])
  })

  it("adds the branch for a worktree", () => {
    const branch = field(flowFields({ type: "worktree", branch: "x" }), "branch")
    expect(branch.group).toBe("workspace")
    expect(readField(branch, "")).toMatchObject({ ok: false })
    expect(readField(branch, "fl0/{{run.id}}")).toEqual({ ok: true, value: "fl0/{{run.id}}" })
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
