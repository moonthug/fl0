import { describe, expect, it } from "vitest"
import { Edge, FlowFields, Node, Policy, Retry, TriggerInput, Workspace } from "./schema.ts"

describe("Policy", () => {
  it("defaults minNodeUsd to $1 and leaves reserveUsd for the engine to work out", () => {
    expect(Policy.parse({ budgetUsd: 10 })).toEqual({ budgetUsd: 10, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] })
  })

  it("runs at most two agent Nodes at once unless maxAgents says otherwise, and refuses a cap below one", () => {
    expect(Policy.parse({ budgetUsd: 10 }).maxAgents).toBe(2)
    expect(Policy.parse({ budgetUsd: 10, maxAgents: 4 }).maxAgents).toBe(4)
    for (const maxAgents of [0, 1.5]) expect(Policy.safeParse({ budgetUsd: 10, maxAgents }).success).toBe(false)
  })

  it("leaves undoOnFailure out, for undos to run, and keeps a false one", () => {
    expect(Policy.parse({ budgetUsd: 10 }).undoOnFailure).toBeUndefined()
    expect(Policy.parse({ budgetUsd: 10, undoOnFailure: false }).undoOnFailure).toBe(false)
    expect(Policy.safeParse({ budgetUsd: 10, undoOnFailure: "no" }).success).toBe(false)
  })

  it("keeps a reserve and minimum it is given", () => {
    expect(Policy.parse({ budgetUsd: 10, minNodeUsd: 0.5, reserveUsd: 2 })).toMatchObject({ minNodeUsd: 0.5, reserveUsd: 2 })
  })

  it("refuses a reserve that takes the whole budget, since no agent could ever start", () => {
    for (const reserveUsd of [10, 12]) {
      const parsed = Policy.safeParse({ budgetUsd: 10, reserveUsd })
      expect(parsed.success).toBe(false)
      expect(parsed.error?.issues).toEqual([expect.objectContaining({ path: ["reserveUsd"], message: `reserveUsd ($${reserveUsd}) must be less than budgetUsd ($10)` })])
    }
  })
})

// The canvas shows each field's description beside its input, so a field added without one would show none.
describe("descriptions", () => {
  const undescribed = (shape: Record<string, { description?: string }>, skip: string[] = []) =>
    Object.entries(shape).filter(([key, field]) => !skip.includes(key) && !field.description?.trim()).map(([key]) => key)

  it.each(Node.options.map(o => [o.shape.type.value, o] as const))("describes every field of the %s node", (_, schema) => {
    expect(undescribed(schema.shape, ["type"])).toEqual([])
  })

  it("describes every field of an edge a person edits", () => {
    expect(undescribed(Edge.shape, ["from", "to", "on", "guessed", "points"])).toEqual([])
    expect([...undescribed(Edge.shape.from.shape), ...undescribed(Edge.shape.to.shape)]).toEqual([])
  })

  it("describes every field of a policy and a retry", () => {
    expect(undescribed(Policy.shape)).toEqual([])
    expect(undescribed(Retry.shape)).toEqual([])
  })

  it("describes a Flow's id and name and a worktree's branch", () => {
    expect(undescribed(FlowFields.shape, ["version", "policy", "workspace", "nodes", "edges"])).toEqual([])
    expect(undescribed(Workspace.options[1].shape, ["type"])).toEqual([])
  })
})

// An empty input shows a field's first example as its placeholder, so a field typed as free text needs one.
describe("examples", () => {
  type Def = { type: string; innerType?: Def; element?: { def: Def }; valueType?: { def: Def } }
  type Field = { def: Def; meta(): { examples?: unknown[] } | undefined }
  const unwrap = (field: Field): Field => (field.def.type === "optional" || field.def.type === "default" ? unwrap(field.def.innerType as unknown as Field) : field)
  const examplesOf = (field: Field): unknown[] | undefined => field.meta()?.examples ?? (unwrap(field) !== field ? unwrap(field).meta()?.examples : undefined)
  // Text, numbers, lists of text and records of text are typed by hand; enums, pickers and tick boxes are chosen from.
  const typed = (field: Field) => {
    const d = unwrap(field).def
    if (d.type === "string" || d.type === "number") return true
    if (d.type === "array") return d.element!.def.type === "string"

    return d.type === "record"
  }
  const missing = (shape: Record<string, unknown>, skip: string[] = []) =>
    Object.entries(shape as Record<string, Field>).filter(([key, f]) => !skip.includes(key) && typed(f) && !examplesOf(f)?.length).map(([key]) => key)

  it.each(Node.options.map(o => [o.shape.type.value, o] as const))("gives every free-text field of the %s node an example", (_, schema) => {
    expect(missing(schema.shape, ["skills", "tools"])).toEqual([])
  })

  it("gives every free-text field of an edge, policy, retry, Flow and worktree an example", () => {
    expect(missing(Edge.shape, ["from", "to", "port", "points"])).toEqual([])
    expect(missing(Policy.shape)).toEqual([])
    expect(missing(Retry.shape, ["on"])).toEqual([])
    expect(missing(FlowFields.shape, ["version", "format", "nodes", "edges"])).toEqual([])
    expect(missing(Workspace.options[1].shape)).toEqual([])
  })

  it("shows the default as the example where there is one", () => {
    const shape = Node.options.find(o => o.shape.type.value === "agent")!.shape as unknown as Record<string, Field>

    expect(examplesOf(shape.maxTurns!)).toEqual([60])
    expect(examplesOf(shape.budgetUsd!)).toEqual([2])
  })

  it("writes code in descriptions between backticks, closing every one", () => {
    const all = [...Node.options.flatMap(o => Object.values(o.shape)), ...Object.values(Edge.shape), ...Object.values(Policy.shape), ...Object.values(Retry.shape)]
    // An odd number of single backticks outside a double-backtick span would leave one shown literally.
    const unbalanced = all.map(f => (f as { description?: string }).description ?? "").filter(d => d.replace(/``.*?``/g, "").split("`").length % 2 === 0)

    expect(unbalanced).toEqual([])
  })
})

describe("a store Node's undo", () => {
  const store = { id: "pr", type: "store", label: "PR", adapter: "github", op: "openPullRequest", x: 0, y: 0 }

  it("is optional, and takes an op with args that default to none", () => {
    expect(Node.parse(store)).not.toHaveProperty("undo")
    expect(Node.parse({ ...store, undo: { op: "closePullRequest" } })).toMatchObject({ undo: { op: "closePullRequest", args: {} } })
    expect(Node.parse({ ...store, undo: { op: "closePullRequest", args: { number: "{{nodes.pr.output.number}}" } } })).toMatchObject({ undo: { args: { number: "{{nodes.pr.output.number}}" } } })
  })

  it("needs an op", () => {
    expect(Node.safeParse({ ...store, undo: { args: {} } }).success).toBe(false)
  })
})

describe("SubflowNode", () => {
  const sub = { id: "sub", type: "subflow", label: "Sub", x: 0, y: 0, flow: "run-checks" }

  it("takes an input of templated text by key, and none at all", () => {
    expect(Node.parse({ ...sub, each: "trigger.files", input: { path: "{{item.path}}" } })).toMatchObject({ each: "trigger.files", input: { path: "{{item.path}}" } })
    expect(Node.parse(sub)).not.toHaveProperty("input")
    expect(Node.safeParse({ ...sub, input: { path: 1 } }).success).toBe(false)
  })
})

describe("a manual trigger's inputs", () => {
  const trigger = { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 }

  it("parses declared inputs, with type string and not required by default", () => {
    const node = Node.parse({ ...trigger, inputs: [
      { key: "issue", type: "object", required: true, description: "The ticket to build" },
      { key: "dryRun", type: "boolean", default: "false" },
      { key: "sha" },
    ] }) as { inputs?: unknown[] }
    expect(node.inputs).toEqual([
      { key: "issue", type: "object", required: true, description: "The ticket to build" },
      { key: "dryRun", type: "boolean", required: false, default: "false" },
      { key: "sha", type: "string", required: false },
    ])
  })

  it("still parses a trigger without inputs", () => {
    expect(Node.parse(trigger)).not.toHaveProperty("inputs")
  })

  it("refuses an input without a key or with an unknown type", () => {
    expect(Node.safeParse({ ...trigger, inputs: [{ key: "" }] }).success).toBe(false)
    expect(Node.safeParse({ ...trigger, inputs: [{ key: "a", type: "date" }] }).success).toBe(false)
  })
})

describe("a trigger input's key and help", () => {
  it("takes only a top-level name, and none that would reach an object's prototype", () => {
    for (const key of ["issue", "dry-run", "pr_number"]) expect(TriggerInput.safeParse({ key }).success).toBe(true)
    for (const key of ["issue.key", "__proto__", "constructor", "prototype", "1st", "a b"]) expect(TriggerInput.safeParse({ key }).success).toBe(false)
  })

  it("says only fl0 run and Start Run apply the type and default, and a subflow Node passes its input as given", () => {
    for (const field of [TriggerInput.shape.type, TriggerInput.shape.default]) {
      expect(field.description).toMatch(/only `fl0 run` and Start Run/i)
      expect(field.description).toMatch(/subflow Node/)
    }
  })
})

describe("a Subflow's fields", () => {
  const base = { id: "f", name: "F", version: 1, policy: { budgetUsd: 1 }, nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 }], edges: [] }

  it("parses kind and typed outputs, and leaves both out of an old Flow", () => {
    const sub = FlowFields.parse({ ...base, kind: "subflow", outputs: [{ key: "ok", type: "boolean", value: "{{trigger.ok}}" }] })
    expect(sub).toMatchObject({ kind: "subflow", outputs: [{ key: "ok", type: "boolean", value: "{{trigger.ok}}" }] })
    const old = FlowFields.parse(base)
    expect(old.kind).toBeUndefined()
    expect(old.outputs).toBeUndefined()
  })

  it("refuses an output type it doesn't know", () => {
    expect(FlowFields.safeParse({ ...base, kind: "subflow", outputs: [{ key: "ok", type: "date", value: "x" }] }).success).toBe(false)
  })
})
