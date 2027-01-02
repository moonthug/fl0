import { describe, expect, it } from "vitest"
import { Flow, Node } from "./schema.ts"
import { templatesOf, undoTemplatesOf } from "./templates.ts"
import { validateFlow } from "./validate.ts"

const at = { label: "N", x: 0, y: 0 }
const node = (over: Record<string, unknown>) => Node.parse({ id: "n", ...at, ...over })

describe("templatesOf", () => {
  it("names each text of a list or a record by its path", () => {
    expect(templatesOf(node({ type: "script", cmd: ["echo", "{{run.id}}"] }))).toEqual({ "cmd.0": "echo", "cmd.1": "{{run.id}}" })
    expect(templatesOf(node({ type: "store", adapter: "a", op: "b", args: { type: "{{trigger.a}}" } }))).toEqual({ "args.type": "{{trigger.a}}" })
    expect(templatesOf(node({ type: "subflow", flow: "f", input: { path: "{{item}}" } }))).toEqual({ "input.path": "{{item}}" })
  })

  it("leaves out what keys an answer, and the kinds of answer and channel", () => {
    const form = { kind: "form", fields: [{ name: "why", label: "Why?", choices: ["{{trigger.a}}"] }] }

    expect(templatesOf(node({ type: "human", question: "Q", channels: [{ type: "ui", room: "#r" }], options: form, timeoutMin: 1 }))).toEqual({
      question: "Q",
      "options.fields.0.label": "Why?",
      "options.fields.0.choices.0": "{{trigger.a}}",
      "channels.0.room": "#r",
    })
  })

  it("reads a rubric only when a judge does, and nothing of a trigger", () => {
    expect(templatesOf(node({ type: "decision", mode: "judge", rubric: "R" }))).toEqual({ rubric: "R" })
    expect(templatesOf(node({ type: "decision", mode: "expr", expr: "true", rubric: "R" }))).toEqual({})
    expect(templatesOf(node({ type: "trigger", source: "manual", config: { repo: "{{run.id}}" } }))).toEqual({})
  })
})

describe("a judge's rubric", () => {
  it("is refused when it names a node that isn't there", () => {
    const flow = Flow.parse({
      id: "f", name: "F", version: 1, policy: { budgetUsd: 1 },
      nodes: [
        { id: "start", type: "trigger", source: "manual", ...at },
        { id: "pick", type: "decision", mode: "judge", rubric: "Is {{nodes.typo.output}} good?", ...at },
        { id: "end", type: "end", ...at },
      ],
      edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "pick", port: "in" } }, { id: "b", from: { node: "pick", port: "yes" }, to: { node: "end", port: "in" } }, { id: "c", from: { node: "pick", port: "no" }, to: { node: "end", port: "in" } }],
    })
    const checked = validateFlow(flow)

    expect(checked.ok ? [] : checked.issues).toContainEqual({ path: "nodes.pick.rubric", message: "unknown reference {{nodes.typo.output}}" })
  })
})

describe("a store Node's undo args", () => {
  it("are not the node's templates, as they render when the undo runs", () => {
    const node = Node.parse({ id: "pr", type: "store", label: "PR", adapter: "github", op: "o", args: { a: "{{run.id}}" }, undo: { op: "close", args: { number: "{{nodes.pr.output.number}}" } }, x: 0, y: 0 })

    expect(templatesOf(node)).toEqual({ "args.a": "{{run.id}}" })
    expect(undoTemplatesOf(node)).toEqual({ "undo.args.number": "{{nodes.pr.output.number}}" })
  })
})
