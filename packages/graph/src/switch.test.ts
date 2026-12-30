import { describe, expect, it } from "vitest"
import { outputSchemaOf } from "./references.ts"
import { Flow, portOf, portsOf } from "./schema.ts"
import { validateFlow } from "./validate.ts"

const at = { x: 0, y: 0 }
const CASES = [{ id: "good", when: "trigger.ok" }, { id: "retry", when: "trigger.again" }]

function flow(cases: unknown[] = CASES, ports = ["good", "retry", "otherwise"]) {
  return {
    id: "test", name: "Test", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
      { id: "verdict", type: "decision", label: "Verdict", mode: "switch", cases, ...at },
      { id: "end", type: "end", label: "End", ...at },
    ],
    edges: [{ id: "s-v", from: "start", to: "verdict", port: "out" }, ...ports.map(port => ({ id: `v-${port}`, from: "verdict", to: "end", port }))],
  }
}

const messages = (input: unknown) => {
  const checked = validateFlow(input)

  return checked.ok ? [] : checked.issues.map(i => i.message)
}

describe("a switch", () => {
  it("has its cases in order as ports, then otherwise", () => {
    expect(portsOf({ type: "decision", mode: "switch", cases: CASES })).toEqual(["good", "retry", "otherwise"].map(id => ({ id, kind: "branch", label: id })))
  })

  it("leaves a boolean and a judge on yes and no, whatever cases they still hold", () => {
    for (const mode of ["expr", "judge"] as const) expect(portsOf({ type: "decision", mode, cases: CASES }).map(p => p.id)).toEqual(["yes", "no"])
  })

  it("defaults an edge with no port to its first case", () => {
    expect(portOf({ from: "verdict" }, Flow.parse(flow()))).toBe("good")
  })

  it("validates with an edge on every way out", () => {
    expect(validateFlow(flow())).toMatchObject({ ok: true, warnings: [] })
  })

  it("declares its choice as output, so a later reference is checked", () => {
    expect(outputSchemaOf(Flow.parse(flow()).nodes[1]!)).toMatchObject({ properties: { choice: { enum: ["good", "retry", "otherwise"] } } })
  })

  it.each([
    ["no cases", flow([], ["otherwise"]), "a switch needs at least one case"],
    ["a case twice", flow([CASES[0], CASES[0]], ["good", "otherwise"]), 'case "good" is listed twice'],
    ["a case called otherwise", flow([{ id: "otherwise", when: "true" }], ["otherwise"]), '"otherwise" is every switch\'s last way out; give the case another name'],
    ["a blank condition", flow([{ id: "good", when: " " }], ["good", "otherwise"]), 'case "good" needs a condition'],
    ["a case with no edge", flow(CASES, ["good", "otherwise"]), '"retry" has no edge out'],
    ["no edge on otherwise", flow(CASES, ["good", "retry"]), '"otherwise" has no edge out'],
    ["an edge on a port it lacks", flow(CASES, ["good", "retry", "otherwise", "yes"]), 'no port "yes": verdict has ports good, retry, otherwise'],
  ])("is refused with %s", (_, input, message) => {
    expect(messages(input)).toContain(message)
  })

  it("is refused with a condition that isn't JSONata, or reads a node that isn't upstream", () => {
    expect(messages(flow([{ id: "good", when: "(" }], ["good", "otherwise"])).join()).toContain('case "good": invalid JSONata')
    expect(messages(flow([{ id: "good", when: "nodes.end.output.x" }], ["good", "otherwise"])).join()).toContain("not upstream")
  })
})
