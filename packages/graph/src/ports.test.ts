import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { Flow, isFailure, isNoEdge, PORTS, portOf, portsOf, RUN_PORTS, type FlowEdge } from "./schema.ts"
import { migrateFlow } from "./migrations.ts"
import { validateFlow } from "./validate.ts"

const flowsDir = new URL("../../../flows/", import.meta.url)
const read = (name: string) => JSON.parse(readFileSync(new URL(name, flowsDir), "utf8"))
const files = readdirSync(flowsDir).filter(f => f.endsWith(".json")).sort()

type Row = { port: string; when?: string }

// Each edge's port and `when`, in the file and once parsed: no Flow keeps a `when` that only restates its port.
const expected: Record<string, Record<string, Row>> = {
  "agent-smoke.json": {
    "s-r": { port: "out" },
    again: { port: "out", when: "output.seen = false" },
    "r-d": { port: "out", when: "output.seen = true" },
    "done-end": { port: "out" },
  },
  "bug-to-pr.json": {
    "bug-board": { port: "out" },
    "bug-triage": { port: "out" },
    "triage-clear": { port: "out" },
    "clear-yes": { port: "yes" },
    "clear-no": { port: "no" },
    "ask-fix": { port: "answered" },
    "fix-gates": { port: "out" },
    "gates-fail": { port: "fail" },
    "board-start-end-started": { port: "out" },
    "ask-review-end-asked": { port: "out" },
    "board-review-end-linked": { port: "out" },
    "gates-publish": { port: "pass" },
    "publish-review": { port: "out" },
    "review-fail": { port: "out", when: "output.output.`post-review`.approved = false and edges.`review-fail`.traversals < 2" },
    "review-out": { port: "out", when: "output.output.`post-review`.approved = false and edges.`review-fail`.traversals >= 2" },
    "reviews-fail": { port: "out", when: "output.output.`post-review`.approved = true and output.output.`post-code`.approved = false and edges.`reviews-fail`.traversals < 2" },
    "reviews-out": { port: "out", when: "output.output.`post-review`.approved = true and output.output.`post-code`.approved = false and edges.`reviews-fail`.traversals >= 2" },
    "browser-fail": { port: "out", when: "output.output.`post-browser`.approved = false and edges.`browser-fail`.traversals < 2" },
    "browser-out": { port: "out", when: "output.output.`post-browser`.approved = false and edges.`browser-fail`.traversals >= 2" },
    "review-pass": { port: "out", when: "output.output.`post-review`.approved = true and output.output.`post-code`.approved = true and $not(output.output.`post-browser`.approved = false)" },
    "ready-pr-board-review": { port: "out" },
    "ready-pr-ask-review": { port: "out" },
    "open-yes": { port: "yes" },
    "tell-pr-end-open": { port: "out" },
    "run-open": { port: "error", when: "$exists(nodes.publish.output.output.pr.number)" },
  },
  "build-and-gates.json": {
    "start-build": { port: "out" },
    "build-gates": { port: "out" },
    "gates-fail": { port: "fail" },
    "gates-pass": { port: "pass" },
  },
  "fl0-pr-merge.json": {
    "approved-pr": { port: "out" },
    "pr-approver": { port: "out" },
    "approver-kind": { port: "out" },
    "kind-yes": { port: "yes" },
    "kind-no": { port: "no" },
    "rework-yes": { port: "yes" },
    "rework-no": { port: "no" },
    "rework-key-yes": { port: "yes" },
    "rework-key-no": { port: "no" },
    "issue-bots": { port: "out" },
    "bots-yes": { port: "yes" },
    "bots-no": { port: "no" },
    "review-to-note": { port: "out" },
    "note-todo": { port: "out" },
    "todo-end": { port: "out" },
    "go-yes": { port: "yes" },
    "go-no": { port: "no" },
    "conflicts-no": { port: "no" },
    "conflicts-yes": { port: "yes" },
    "committer-branch": { port: "out" },
    "branch-update": { port: "out" },
    "update-clean": { port: "out", when: '$contains(output.stdout, "merged")' },
    "update-stuck": { port: "out", when: '$contains(output.stdout, "conflicts")' },
    "resolve-yes": { port: "out", when: "output.resolved = true" },
    "confirm-checks": { port: "out" },
    "resolve-no": { port: "out", when: "output.resolved != true" },
    "checks-pass": { port: "pass" },
    "checks-fail": { port: "fail" },
    "behind-moved": { port: "out" },
    "moved-again": { port: "yes", when: "edges.`moved-again`.traversals < 3" },
    "moved-out": { port: "yes", when: "edges.`moved-again`.traversals >= 3" },
    "moved-no": { port: "no" },
    "push-head": { port: "out" },
    "head-merge": { port: "out" },
    "merge-ticket": { port: "out" },
    "merge-updated-ticket": { port: "out" },
    "ticket-yes": { port: "yes" },
    "ticket-no": { port: "no" },
    "run-tell": { port: "error" },
    "done-merged": { port: "out" },
    "tell-unresolved-end-unresolved": { port: "out" },
    "tell-failed-end-checks-failed": { port: "out" },
    "tell-moving-end-moving": { port: "out" },
    "tell-end-not-merged": { port: "out" },
  },
  "fl0-pick-next.json": {
    "every-15-board": { port: "out" },
    "board-room": { port: "out" },
    "room-candidates": { port: "yes" },
    "room-end-busy": { port: "no" },
    "candidates-any": { port: "out" },
    "any-pick": { port: "yes" },
    "any-end-empty": { port: "no" },
    "pick-picked": { port: "out" },
    "picked-propose": { port: "yes" },
    "picked-end-none": { port: "no" },
    "propose-ask": { port: "out" },
    "ask-yes": { port: "answered" },
    "ask-expired": { port: "timeout" },
    "yes-to-todo": { port: "yes" },
    "yes-park": { port: "no" },
    "to-todo-unpropose": { port: "out" },
    "unpropose-end-moved": { port: "out" },
    "park-end-parked": { port: "out" },
    "expired-end-no-answer": { port: "out" },
  },
  "fl0-research.json": {
    "noon-backlog": { port: "out" },
    "backlog-research": { port: "out" },
    "research-file": { port: "out" },
    "file-end": { port: "out" },
  },
  "fl0-ticket-to-pr.json": {
    "ready-board": { port: "out" },
    "ready-install": { port: "out" },
    "install-findings": { port: "out" },
    "findings-triage": { port: "out" },
    "triage-clear": { port: "out" },
    "clear-yes": { port: "yes" },
    "clear-no": { port: "no" },
    "blocked-prs": { port: "out" },
    "prs-onpr": { port: "out" },
    "onpr-yes": { port: "yes" },
    "onpr-no": { port: "no" },
    "pr-question-ask": { port: "out" },
    "ask-answered": { port: "answered" },
    "answered-triage": { port: "out" },
    "ask-timeout": { port: "timeout" },
    "note-board": { port: "out" },
    "ready-board-pr": { port: "out" },
    "ready-ask-review": { port: "out" },
    "run-open": { port: "error", when: "$exists(nodes.publish.output.output.pr.number)" },
    "open-tell": { port: "yes" },
    "tell-ticket": { port: "out" },
    "tell-board": { port: "out" },
    "board-open-end": { port: "out" },
    "board-review": { port: "out" },
    "asked-too-many": { port: "out" },
    "too-many-yes": { port: "yes" },
    "too-many-no": { port: "no" },
    "give-up-board-end-gave-up": { port: "out" },
    "no-answer-end-no-answer": { port: "out" },
    "board-start-end-started": { port: "out" },
    "ask-review-end-asked": { port: "out" },
    "board-review-end-in-review": { port: "out" },
    "build-publish": { port: "out" },
    "publish-review": { port: "out" },
    "review-fail": { port: "out", when: "output.output.`post-review`.approved = false and edges.`review-fail`.traversals < 2" },
    "review-out": { port: "out", when: "output.output.`post-review`.approved = false and edges.`review-fail`.traversals >= 2" },
    "reviews-fail": { port: "out", when: "output.output.`post-review`.approved = true and output.output.`post-code`.approved = false and edges.`reviews-fail`.traversals < 2" },
    "reviews-out": { port: "out", when: "output.output.`post-review`.approved = true and output.output.`post-code`.approved = false and edges.`reviews-fail`.traversals >= 2" },
    "browser-fail": { port: "out", when: "output.output.`post-browser`.approved = false and edges.`browser-fail`.traversals < 2" },
    "browser-out": { port: "out", when: "output.output.`post-browser`.approved = false and edges.`browser-fail`.traversals >= 2" },
    "review-pass": { port: "out", when: "output.output.`post-review`.approved = true and output.output.`post-code`.approved = true and $not(output.output.`post-browser`.approved = false)" },
  },
  "pr-publish.json": {
    "start-committer": { port: "out" },
    "committer-publish": { port: "out" },
    "publish-push": { port: "out" },
    "push-pr": { port: "out" },
    "pr-reply-fixed": { port: "out" },
    "reply-fixed-end-published": { port: "out" },
  },
  "pr-review.json": {
    "start-score": { port: "out" },
    "review-post": { port: "out" },
    "review-pass": { port: "out", when: "output.approved = true" },
    "review-pass-gpt": { port: "out", when: "output.approved = true" },
    "gpt-post": { port: "out" },
    "code-post": { port: "out" },
    "code-reviews": { port: "out" },
    "gpt-reviews": { port: "out" },
    "reviews-pass": { port: "yes" },
    "browser-shots": { port: "out" },
    "shots-post": { port: "out" },
    "score-model": { port: "out" },
    "model-review": { port: "out" },
    "scope-web": { port: "out" },
    "web-yes": { port: "yes" },
    "review-changes": { port: "out", when: "output.approved = false" },
    "reviews-changes": { port: "no" },
    "web-no": { port: "no" },
    "browser-pass": { port: "out", when: "output.approved = true" },
    "browser-changes": { port: "out", when: "output.approved = false" },
  },
  "run-doctor.json": {
    "failed-read": { port: "out" },
    "read-where": { port: "out" },
    "where-yes": { port: "yes" },
    "where-no": { port: "no" },
    "clean-ticket": { port: "out" },
    "diagnose-clean": { port: "out" },
    "ticket-yes": { port: "yes" },
    "ticket-no": { port: "no" },
    "tell-ticket-said": { port: "out" },
    "tell-pr-said": { port: "out" },
  },
  "self-check.json": {
    "start-checks": { port: "out" },
    "checks-ok": { port: "pass" },
    "checks-not-ok": { port: "fail" },
  },
  "self-improvement-fix.json": {
    "start-open": { port: "out" },
    "open-versions": { port: "out" },
    "versions-due": { port: "out" },
    "due-install": { port: "yes" },
    "due-wait": { port: "no" },
    "wait-waited": { port: "out" },
    "install-edit": { port: "out" },
    "edit-gate": { port: "out" },
    "gate-retry": { port: "fail", when: "edges.`gate-retry`.traversals < 1" },
    "gate-stop": { port: "fail", when: "edges.`gate-retry`.traversals >= 1" },
    "failed-stopped": { port: "out" },
    "gate-committer": { port: "pass" },
    "committer-publish": { port: "out" },
    "publish-push": { port: "out" },
    "push-pr": { port: "out" },
    "pr-version": { port: "out" },
    "version-link": { port: "out" },
    "link-end": { port: "out" },
  },
  "self-improvement.json": {
    "monday-stats": { port: "out" },
    "start-stats": { port: "out" },
    "stats-experiments": { port: "out" },
    "experiments-backlog": { port: "out" },
    "backlog-declined": { port: "out" },
    "declined-diagnose": { port: "out" },
    "diagnose-report": { port: "out" },
    "report-keep": { port: "out" },
    "keep-any": { port: "yes" },
    "any-ask": { port: "yes" },
    "any-nothing": { port: "no" },
    "ask-approved": { port: "answered" },
    "ask-unanswered": { port: "timeout" },
    "approved-tickets": { port: "yes" },
    "approved-nocode": { port: "no" },
    "tickets-fixes": { port: "out" },
    "fixes-fix": { port: "yes" },
    "fixes-end": { port: "no" },
    "fix-opened": { port: "out" },
  },
}

const rows = (edges: FlowEdge[]) =>
  Object.fromEntries(edges.map(e => [e.id, { port: e.port, ...(e.when !== undefined && { when: e.when }) }]))

describe("the Flows in flows/", () => {
  it("has a table for every Flow", () => {
    expect(Object.keys(expected).sort()).toEqual(files)
  })

  it.each(files)("%s names each edge's port itself, with no redundant when, and parsing keeps both", file => {
    const raw = read(file) as { edges: FlowEdge[] }
    const flow = Flow.parse(raw)

    expect(raw.edges.map(e => [e.id, e.port])).toEqual(Object.entries(expected[file]!).map(([id, row]) => [id, row.port]))
    expect(rows(flow.edges)).toEqual(expected[file])
    expect(rows(raw.edges)).toEqual(expected[file])
    expect(flow.edges.filter(e => e.port === undefined)).toEqual([])
    expect(flow.edges.filter(e => "on" in e)).toEqual([])
  })

  it.each(files)("%s validates with no warnings, so no port is guessed and no branch stops short of an End", file => {
    expect(validateFlow(read(file))).toMatchObject({ ok: true, warnings: [] })
  })
})

describe("PORTS", () => {
  it.each([
    ["trigger", ["out"]], ["agent", ["out"]], ["script", ["out"]], ["store", ["out"]], ["subflow", ["out"]],
    ["gate", ["pass", "fail"]], ["decision", ["yes", "no"]], ["human", ["answered", "timeout"]], ["end", []],
  ] as const)("gives %s the ports %j, the first the default", (type, ids) => {
    expect(PORTS[type].map(p => p.id)).toEqual(ids)
    expect(portsOf(type)).toBe(PORTS[type])
  })

  it("gives no node type an error port, and the run only that one", () => {
    expect(Object.values(PORTS).flat().map(p => p.id)).not.toContain("error")
    expect(portsOf("run")).toBe(RUN_PORTS)
    expect(RUN_PORTS).toEqual([{ id: "error", kind: "out", label: "error" }])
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
      { id: "done", type: "end", label: "E", x: 0, y: 0 },
    ],
    edges: [],
  })

  it("gives an edge's own port, else its source's default", () => {
    expect(portOf({ from: "ok", port: "no" }, flow)).toBe("no")
    expect(portOf({ from: "ok" }, flow)).toBe("yes")
    expect(portOf({ from: "start" }, flow)).toBe("out")
    expect(portOf({ from: "run" }, flow)).toBe("error")
    expect(portOf({ from: "nowhere" }, flow)).toBeUndefined()
    expect(portOf({ from: "done" }, flow)).toBeUndefined()
  })
})

describe("a guessed port", () => {
  it("is warned of by validation, and the Flow still loads", () => {
    const flow = {
      id: "f", name: "F", version: 1, policy: { budgetUsd: 1 },
      nodes: [
        { id: "start", type: "trigger", label: "S", source: "manual", x: 0, y: 0 },
        { id: "ok", type: "decision", label: "D", mode: "expr", expr: "true", x: 0, y: 0 },
        { id: "say", type: "script", label: "Say", cmd: ["true"], x: 0, y: 0 },
        { id: "end", type: "end", label: "End", x: 0, y: 0 },
      ],
      edges: [
        { id: "start-ok", from: "start", to: "ok" },
        { id: "ok-yes", from: "ok", to: "say", when: '$type(output) = "string"' },
        { id: "say-end", from: "say", to: "end" },
      ],
    }

    expect(validateFlow(flow)).toMatchObject({
      ok: true,
      warnings: [
        { path: "edges.ok-yes.port", message: "edge ok-yes: port guessed as yes; set its port to yes or no" },
      ],
    })
  })
})

describe("the migration from format 1, on edges", () => {
  const nodes = [
    { id: "start", type: "trigger" },
    { id: "work", type: "agent" },
    { id: "ok", type: "decision" },
    { id: "check", type: "gate" },
    { id: "ask", type: "human" },
  ]
  const upgrade = (edge: Record<string, unknown>) => ((migrateFlow({ nodes, edges: [{ id: "e", to: "work", ...edge }] }) as { flow: { edges: unknown[] } }).flow.edges[0])

  it("puts the run's failure edge on its error port", () => {
    expect(upgrade({ from: "run", on: "failure", when: "x" })).toEqual({ id: "e", from: "run", to: "work", port: "error", when: "x" })
  })

  it("puts a timeout edge on the timeout port", () => {
    expect(upgrade({ from: "ask", on: "timeout" })).toEqual({ id: "e", from: "ask", to: "work", port: "timeout" })
  })

  it.each([undefined, "output = true", " output=true "])("puts a decision edge with when %j on yes, dropping the when", when => {
    expect(upgrade({ from: "ok", ...(when !== undefined && { when }) })).toEqual({ id: "e", from: "ok", to: "work", port: "yes" })
  })

  it.each(["output = false", "not output", "$not(output)", "$not( output )"])("puts a decision edge with when %j on no, dropping the when", when => {
    expect(upgrade({ from: "ok", when })).toEqual({ id: "e", from: "ok", to: "work", port: "no" })
  })

  it("puts output != true on no but keeps it, since it is not $boolean's false", () => {
    expect(upgrade({ from: "ok", when: "output != true" })).toEqual({ id: "e", from: "ok", to: "work", port: "no", when: "output != true" })
  })

  it.each([["output.exitCode = 0", "pass"], ["output.exitCode != 0", "fail"], ["output.exitCode=0", "pass"]])("puts a gate edge with when %j on %s, dropping the when", (when, port) => {
    expect(upgrade({ from: "check", when })).toEqual({ id: "e", from: "check", to: "work", port })
  })

  it.each([
    ["ok", "yes", "output = true"],
    ["ok", "no", "output = false"],
    ["ok", "no", "not output"],
    ["ok", "no", "$not(output)"],
    ["check", "pass", "output.exitCode = 0"],
    ["check", "fail", "output.exitCode != 0"],
  ])("drops the when %s's %s port makes redundant on an edge that already names it", (from, port, when) => {
    expect(upgrade({ from, port, when })).toEqual({ id: "e", from, to: "work", port })
  })

  it("keeps any other when on a port", () => {
    expect(upgrade({ from: "ok", port: "yes", when: "output.score > 3" })).toMatchObject({ port: "yes", when: "output.score > 3" })
    expect(upgrade({ from: "ok", port: "no", when: "output != true" })).toMatchObject({ port: "no", when: "output != true" })
    expect(upgrade({ from: "check", port: "pass", when: "output.exitCode != 0" })).toMatchObject({ port: "pass", when: "output.exitCode != 0" })
    expect(upgrade({ from: "work", port: "out", when: "output = true" })).toMatchObject({ port: "out", when: "output = true" })
    expect(upgrade({ from: "ok", when: "output.score > 3" })).toMatchObject({ port: "yes", when: "output.score > 3", guessed: true })
  })

  it("guesses the default port for a decision or gate edge whose when names no port", () => {
    expect(upgrade({ from: "ok", when: "output.x > 1" })).toEqual({ id: "e", from: "ok", to: "work", port: "yes", when: "output.x > 1", guessed: true })
    expect(upgrade({ from: "check", when: "output.stdout = ''" })).toMatchObject({ port: "pass", guessed: true })
  })

  it("puts any other edge on its source's default port, dropping a success `on`", () => {
    expect(upgrade({ from: "work", when: "output.a" })).toEqual({ id: "e", from: "work", to: "work", port: "out", when: "output.a" })
    expect(upgrade({ from: "work", on: "success" })).toEqual({ id: "e", from: "work", to: "work", port: "out" })
    expect(upgrade({ from: "start" })).toEqual({ id: "e", from: "start", to: "work", port: "out" })
    expect(upgrade({ from: "ask" })).toEqual({ id: "e", from: "ask", to: "work", port: "answered" })
    expect(upgrade({ from: "run" })).toEqual({ id: "e", from: "run", to: "work", port: "error" })
  })

  it("puts a gate edge with no when on pass without marking it, since it is taken either way today", () => {
    expect(upgrade({ from: "check" })).toEqual({ id: "e", from: "check", to: "work", port: "pass" })
  })

  it("leaves an edge from an unknown source without a port, for validation to name the source", () => {
    expect(upgrade({ from: "nowhere" })).toEqual({ id: "e", from: "nowhere", to: "work" })
  })

  it("leaves a node's failure edge for validation to refuse", () => {
    expect(upgrade({ from: "work", on: "failure" })).toEqual({ id: "e", from: "work", to: "work", on: "failure" })
  })

  it("leaves an edge with a port alone", () => {
    expect(upgrade({ from: "ok", port: "no", when: "output = true" })).toEqual({ id: "e", from: "ok", to: "work", port: "no", when: "output = true" })
  })

  it("drops an old on that says the same as the edge's port", () => {
    expect(upgrade({ from: "work", port: "out", on: "success" })).toEqual({ id: "e", from: "work", to: "work", port: "out" })
    expect(upgrade({ from: "ask", port: "timeout", on: "timeout" })).toEqual({ id: "e", from: "ask", to: "work", port: "timeout" })
    expect(upgrade({ from: "run", port: "error", on: "failure" })).toEqual({ id: "e", from: "run", to: "work", port: "error" })
  })
})

describe("isNoEdge", () => {
  it("reads a decision's port before its when", () => {
    expect(isNoEdge({ port: "no", when: "output = true" })).toBe(true)
    expect(isNoEdge({ port: "yes", when: "output = false" })).toBe(false)
    expect(isNoEdge({ when: "output = false" })).toBe(true)
  })

  it("matches only the no patterns the canvas matched before ports", () => {
    expect(isNoEdge({ when: "output != true" })).toBe(false)
  })
})

describe("validating ports", () => {
  // A frozen format-1 Flow, so these tests keep going through the migrations however flows/bug-to-pr.json changes.
  const base = () => structuredClone(JSON.parse(readFileSync(new URL("./fixtures/bug-to-pr-format-1.json", import.meta.url), "utf8")))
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

  it("saves a parsed Flow with a port on every edge and no on", () => {
    const f = base()
    f.edges.push({ id: "run-err", from: "run", to: "fix", on: "failure" })
    const result = validateFlow(f)
    const saved = JSON.parse(JSON.stringify(result.ok && result.flow)) as { edges: Record<string, unknown>[] }

    expect(saved.edges).toHaveLength(f.edges.length)
    for (const edge of saved.edges) {
      expect(edge).toHaveProperty("port")
      expect(edge).not.toHaveProperty("on")
    }
    expect(saved.edges.at(-1)).toMatchObject({ id: "run-err", port: "error" })
  })
})
