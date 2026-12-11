import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { Flow, isFailure, isNoEdge, PORTS, portOf, portsOf, RUN_PORTS, upgradeEdges, type FlowEdge } from "./schema.ts"
import { validateFlow } from "./validate.ts"

const flowsDir = new URL("../../../flows/", import.meta.url)
const read = (name: string) => JSON.parse(readFileSync(new URL(name, flowsDir), "utf8"))
const files = readdirSync(flowsDir).filter(f => f.endsWith(".json")).sort()

type Row = { port?: string; when?: string }

// The port and `when` each edge has after parsing; `when` is as in the file, since the engine still follows it.
const expected: Record<string, Record<string, Row>> = {
  "agent-smoke.json": {
    "s-r": {},
    again: { when: "output.seen = false" },
    "r-d": { when: "output.seen = true" },
  },
  "bug-to-pr.json": {
    "bug-board": {},
    "bug-triage": {},
    "triage-clear": {},
    "clear-yes": { port: "yes", when: "output = true" },
    "clear-no": { port: "no", when: "output = false" },
    "ask-fix": {},
    "fix-gates": {},
    "gates-fail": { port: "fail", when: "output.exitCode != 0" },
    "gates-pass": { port: "pass", when: "output.exitCode = 0" },
    "pr-board": {},
    "pr-ask-review": {},
  },
  "fl0-pr-merge.json": {
    "approved-pr": {},
    "pr-approver": {},
    "approver-go": {},
    "go-yes": { port: "yes", when: "output = true" },
    "go-no": { port: "no", when: "output != true" },
    "conflicts-no": { port: "no", when: "output = false" },
    "conflicts-yes": { port: "yes", when: "output = true" },
    "committer-rebase": {},
    "rebase-clean": { when: '$contains(output.stdout, "rebased")' },
    "rebase-stuck": { when: '$contains(output.stdout, "conflicts")' },
    "resolve-yes": { when: "output.resolved = true" },
    "resolve-no": { when: "output.resolved != true" },
    "checks-pass": { port: "pass", when: "output.exitCode = 0" },
    "checks-fail": { port: "fail", when: "output.exitCode != 0" },
    "push-head": {},
    "head-merge": {},
    "merge-ticket": {},
    "merge-rebased-ticket": {},
    "ticket-yes": { port: "yes", when: '$type(output) = "string"' },
    "ticket-no": { port: "yes", when: '$type(output) != "string"' },
    "run-tell": { port: "error" },
  },
  "fl0-research.json": {
    "noon-backlog": {},
    "backlog-research": {},
    "research-file": {},
  },
  "fl0-ticket-to-pr.json": {
    "ready-board": {},
    "ready-install": {},
    "install-triage": {},
    "triage-clear": {},
    "clear-yes": { port: "yes", when: "output = true" },
    "clear-no": { port: "no", when: "output = false" },
    "blocked-ask": {},
    "ask-answered": {},
    "answered-triage": {},
    "ask-timeout": { port: "timeout" },
    "run-give-up": { port: "error", when: 'output.kind = "run:max_traversals" and $contains(output.reason, "clear-no")' },
    "note-board": {},
    "build-gates": {},
    "gates-fail": { port: "fail", when: "output.exitCode != 0" },
    "gates-review": { port: "pass", when: "output.exitCode = 0" },
    "review-pass": { when: "output.approved = true" },
    "review-fail": { when: "output.approved = false" },
    "code-pass": { when: "output.approved = true" },
    "code-fail": { when: "output.approved = false" },
    "scope-web": {},
    "web-yes": { port: "yes", when: "output = true" },
    "web-no": { port: "no", when: "output = false" },
    "browser-pass": { when: "output.approved = true" },
    "shots-committer": {},
    "browser-fail": { when: "output.approved = false" },
    "committer-publish": {},
    "publish-push": {},
    "push-pr": {},
    "pr-board": {},
    "pr-ask-review": {},
    "board-review": {},
    "pr-reviews": {},
  },
  "self-check.json": {
    "start-checks": {},
    "checks-green": {},
    "green-yes": { port: "yes", when: "output = true" },
    "green-no": { port: "no", when: "output = false" },
  },
}

const rows = (edges: FlowEdge[]) =>
  Object.fromEntries(edges.map(e => [e.id, { ...(e.port && { port: e.port }), ...(e.when !== undefined && { when: e.when }) }]))

describe("the Flows in flows/", () => {
  it("has a table for every Flow", () => {
    expect(Object.keys(expected).sort()).toEqual(files)
  })

  it.each(files)("%s parses with each edge on the port the upgrade gives", file => {
    const flow = Flow.parse(read(file))

    expect(rows(flow.edges)).toEqual(expected[file])
    expect(flow.edges.filter(e => "on" in e)).toEqual([])
  })

  it("guesses the port only for fl0-pr-merge's ticket-yes and ticket-no, and warns of each", () => {
    const guessed = files.flatMap(file => Flow.parse(read(file)).edges.filter(e => e.guessed).map(e => `${file}:${e.id}`))
    expect(guessed).toEqual(["fl0-pr-merge.json:ticket-yes", "fl0-pr-merge.json:ticket-no"])

    expect(validateFlow(read("fl0-pr-merge.json"))).toMatchObject({
      ok: true,
      warnings: [
        { path: "edges.ticket-yes.port", message: "edge ticket-yes: port guessed as yes; set yes or no" },
        { path: "edges.ticket-no.port", message: "edge ticket-no: port guessed as yes; set yes or no" },
      ],
    })
  })

  it.each(files.filter(f => f !== "fl0-pr-merge.json"))("%s validates with no warnings", file => {
    expect(validateFlow(read(file))).toMatchObject({ ok: true, warnings: [] })
  })
})

describe("PORTS", () => {
  it.each([
    ["trigger", ["out"]], ["agent", ["out"]], ["script", ["out"]], ["store", ["out"]], ["subflow", ["out"]],
    ["gate", ["pass", "fail"]], ["decision", ["yes", "no"]], ["human", ["answered", "timeout"]],
  ] as const)("gives %s the ports %j, the first the default", (type, ids) => {
    expect(PORTS[type].map(p => p.id)).toEqual(ids)
    expect(portsOf(type)).toBe(PORTS[type])
  })

  it("gives no node type an error port, and the run only that one", () => {
    expect(Object.values(PORTS).flat().map(p => p.id)).not.toContain("error")
    expect(portsOf("run")).toBe(RUN_PORTS)
    expect(RUN_PORTS).toEqual([{ id: "error", kind: "error", label: "error" }])
  })

  it("names the kinds of the branching and timeout ports", () => {
    expect(PORTS.gate.map(p => p.kind)).toEqual(["branch", "branch"])
    expect(PORTS.human.map(p => p.kind)).toEqual(["out", "timeout"])
  })
})

describe("portOf", () => {
  const flow = Flow.parse({
    id: "f", name: "F", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "S", source: "manual", x: 0, y: 0 },
      { id: "ok", type: "decision", label: "D", mode: "expr", expr: "true", x: 0, y: 0 },
    ],
    edges: [],
  })

  it("gives an edge's own port, else its source's default", () => {
    expect(portOf({ from: "ok", port: "no" }, flow)).toBe("no")
    expect(portOf({ from: "ok" }, flow)).toBe("yes")
    expect(portOf({ from: "start" }, flow)).toBe("out")
    expect(portOf({ from: "run" }, flow)).toBe("error")
    expect(portOf({ from: "nowhere" }, flow)).toBeUndefined()
  })
})

describe("upgradeEdges", () => {
  const nodes = [
    { id: "start", type: "trigger" },
    { id: "work", type: "agent" },
    { id: "ok", type: "decision" },
    { id: "check", type: "gate" },
    { id: "ask", type: "human" },
  ]
  const upgrade = (edge: Record<string, unknown>) => (upgradeEdges({ nodes, edges: [{ id: "e", to: "work", ...edge }] }) as { edges: unknown[] }).edges[0]

  it("puts the run's failure edge on its error port", () => {
    expect(upgrade({ from: "run", on: "failure", when: "x" })).toEqual({ id: "e", from: "run", to: "work", port: "error", when: "x" })
  })

  it("puts a timeout edge on the timeout port", () => {
    expect(upgrade({ from: "ask", on: "timeout" })).toEqual({ id: "e", from: "ask", to: "work", port: "timeout" })
  })

  it.each([undefined, "output = true", " output=true "])("puts a decision edge with when %j on yes", when => {
    expect(upgrade({ from: "ok", ...(when !== undefined && { when }) })).toEqual({ id: "e", from: "ok", to: "work", port: "yes", ...(when !== undefined && { when }) })
  })

  it.each(["output = false", "not output", "$not(output)", "$not( output )", "output != true"])("puts a decision edge with when %j on no", when => {
    expect(upgrade({ from: "ok", when })).toEqual({ id: "e", from: "ok", to: "work", port: "no", when })
  })

  it.each([["output.exitCode = 0", "pass"], ["output.exitCode != 0", "fail"], ["output.exitCode=0", "pass"]])("puts a gate edge with when %j on %s", (when, port) => {
    expect(upgrade({ from: "check", when })).toEqual({ id: "e", from: "check", to: "work", port, when })
  })

  it("guesses the default port for a decision or gate edge whose when names no port", () => {
    expect(upgrade({ from: "ok", when: "output.x > 1" })).toEqual({ id: "e", from: "ok", to: "work", port: "yes", when: "output.x > 1", guessed: true })
    expect(upgrade({ from: "check", when: "output.stdout = ''" })).toMatchObject({ port: "pass", guessed: true })
  })

  it("leaves a plain edge on its implied default, dropping a success `on`", () => {
    expect(upgrade({ from: "work", when: "output.a" })).toEqual({ id: "e", from: "work", to: "work", when: "output.a" })
    expect(upgrade({ from: "work", on: "success" })).toEqual({ id: "e", from: "work", to: "work" })
  })

  it("leaves a node's failure edge for validation to refuse", () => {
    expect(upgrade({ from: "work", on: "failure" })).toEqual({ id: "e", from: "work", to: "work", on: "failure" })
  })

  it("leaves an edge with a port alone", () => {
    expect(upgrade({ from: "ok", port: "no", when: "output = true" })).toEqual({ id: "e", from: "ok", to: "work", port: "no", when: "output = true" })
  })
})

describe("isNoEdge", () => {
  it("reads a decision's port before its when", () => {
    expect(isNoEdge({ port: "no", when: "output = true" })).toBe(true)
    expect(isNoEdge({ port: "yes", when: "output = false" })).toBe(false)
    expect(isNoEdge({ when: "output = false" })).toBe(true)
  })
})

describe("validating ports", () => {
  const base = () => structuredClone(read("bug-to-pr.json"))
  const issuesOf = (f: unknown) => {
    const result = validateFlow(f)

    return result.ok ? [] : result.issues
  }

  it("refuses a port its source's type lacks, naming the ones it has", () => {
    const f = base()
    f.edges.push({ id: "fix-yes", from: "fix", to: "gates", port: "yes" })
    f.edges.push({ id: "gates-no", from: "gates", to: "pr", port: "no" })

    expect(issuesOf(f)).toEqual([
      { path: "edges.fix-yes.port", message: 'no port "yes": agent has ports out' },
      { path: "edges.gates-no.port", message: 'no port "no": gate has ports pass, fail' },
    ])
  })

  it("refuses a failure edge from a node", () => {
    const f = base()
    f.edges.push({ id: "fix-failed", from: "fix", to: "gates", on: "failure", maxTraversals: 1 })

    expect(issuesOf(f)).toEqual([
      { path: "edges.fix-failed.on", message: "a node has no error port; give it a retry policy, or handle failures on the run's error port" },
    ])
  })

  it("refuses a run edge on another port, and reads one with none as on error", () => {
    const f = base()
    f.edges.push({ id: "run-out", from: "run", to: "fix", port: "out" })
    expect(issuesOf(f)).toEqual([{ path: "edges.run-out.port", message: '"run" takes only error' }])

    const g = base()
    g.edges.push({ id: "run-any", from: "run", to: "fix" })
    expect(issuesOf(g)).toEqual([])
    expect(isFailure(g.edges.at(-1))).toBe(true)
  })

  it("accepts the run's error edge and a human's timeout edge", () => {
    const f = base()
    f.edges.push({ id: "run-err", from: "run", to: "fix", port: "error" }, { id: "ask-late", from: "ask", to: "fix", port: "timeout", maxTraversals: 1 })

    expect(issuesOf(f)).toEqual([])
  })

  it("saves a parsed Flow with port and no on", () => {
    const f = base()
    f.edges.push({ id: "run-err", from: "run", to: "fix", on: "failure" })
    const result = validateFlow(f)
    const saved = JSON.stringify(result.ok && result.flow.edges)

    expect(saved).toContain('"port":"error"')
    expect(saved).not.toContain('"on":')
  })
})
