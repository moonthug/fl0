import { describe, expect, it } from "vitest"
import { endsInLiteral, expressionSpans } from "./expressions.ts"
import { TEMPLATE_ROOTS } from "./references.ts"

const refs = (text: string, roots?: readonly string[]) => expressionSpans(text, roots).map(s => s.ref)

describe("expressionSpans", () => {
  it("finds a bare path at each root the templates know", () => {
    expect(TEMPLATE_ROOTS).toEqual(["trigger", "nodes", "run"])
    expect(expressionSpans("nodes.fix.output.files > 10")).toEqual([{ from: 0, to: 22, ref: "nodes.fix.output.files", segments: ["nodes", "fix", "output", "files"] }])
    expect(refs("trigger.issue.key = run.branch")).toEqual(["trigger.issue.key", "run.branch"])
  })

  it("finds a path inside a function call", () => {
    expect(expressionSpans("$exists(nodes.pr.output.number)")).toMatchObject([{ from: 8, to: 30, ref: "nodes.pr.output.number" }])
  })

  it("leaves strings alone", () => {
    expect(refs(`"nodes.fix.output" = 'run.id' and nodes.a.output`)).toEqual(["nodes.a.output"])
    expect(refs(`"say \\"nodes.x.y\\"" & nodes.b.output`)).toEqual(["nodes.b.output"])
  })

  it("leaves a path that isn't at a root alone", () => {
    expect(refs("foo.nodes.x")).toEqual([])
    expect(refs("$nodes.x and $count(edges.e.traversals) or output.ok")).toEqual([])
  })

  it("leaves a root alone without a field", () => {
    expect(refs("nodes and trigger")).toEqual([])
  })

  it("reads a backticked id as the id", () => {
    expect(expressionSpans("nodes.`pick-model`.output")).toMatchObject([{ from: 0, to: 25, ref: "nodes.pick-model.output" }])
  })

  it("stops at a predicate or an operator", () => {
    expect(refs("nodes.plan.output.items[0].name")).toEqual(["nodes.plan.output.items"])
    expect(refs("nodes.a.output.n+nodes.b.output.n")).toEqual(["nodes.a.output.n", "nodes.b.output.n"])
  })

  it("skips a regex literal, quotes and all, but not division", () => {
    expect(refs("$contains('text', /nodes.typo.output/)")).toEqual([])
    expect(refs(`$match(run.id, /a"b/i) and nodes.a.output`)).toEqual(["run.id", "nodes.a.output"])
    expect(refs("nodes.a.output.n / nodes.b.output.n")).toEqual(["nodes.a.output.n", "nodes.b.output.n"])
    expect(refs("(nodes.a.output.n)/2 and /x/ ~> $f and nodes.b.output")).toEqual(["nodes.a.output.n", "nodes.b.output"])
  })

  it("reads a path with space around its dots as the same path", () => {
    expect(expressionSpans("nodes . typo .output > 1")).toEqual([{ from: 0, to: 20, ref: "nodes.typo.output", segments: ["nodes", "typo", "output"] }])
    expect(refs("run . id = nodes . ")).toEqual(["run.id"])
  })

  it("keeps a backticked name with a dot as one segment", () => {
    expect(expressionSpans("nodes.plan.output.`build.info`.sha")[0]!.segments).toEqual(["nodes", "plan", "output", "build.info", "sha"])
  })

  it("marks the roots it is given, such as an edge's output", () => {
    expect(refs("output.approved = true")).toEqual([])
    expect(refs("output.approved = true and nodes.a.output", ["output", "nodes"])).toEqual(["output.approved", "nodes.a.output"])
  })

  it("skips comments", () => {
    expect(refs("/* nodes.x.output */ run.id")).toEqual(["run.id"])
  })
})

describe("endsInLiteral", () => {
  it.each([[`"nodes.`, true], [`"a" = 'b`, true], ["/* nodes", true], ["nodes.`pick-", true], ["$match(x, /nodes.", true], ["nodes.a.output.n / nodes.", false], [`"a" = nodes.`, false], ["nodes.`a-b`.", false], ["", false]])("reads %j as %j", (text, inside) => {
    expect(endsInLiteral(text)).toBe(inside)
  })
})
