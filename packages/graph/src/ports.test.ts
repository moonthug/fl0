import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { Flow, inPortsOf, isFailure, NODE_TYPES, PORTS, portsOf, RUN_PORTS, type FlowEdge } from "./schema.ts"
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
    "r-seen": { port: "out" },
    again: { port: "no" },
    "r-d": { port: "yes" },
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
    "review-verdict": { port: "out" },
    "review-fail": { port: "ticket-changes" },
    "review-out": { port: "otherwise" },
    "reviews-fail": { port: "code-changes" },
    "browser-fail": { port: "browser-changes" },
    "review-pass": { port: "approved" },
    "ready-pr-board-review": { port: "out" },
    "ready-pr-ask-review": { port: "out" },
    "open-yes": { port: "yes" },
    "tell-pr-end-open": { port: "out" },
    "run-open": { port: "error", when: "$exists(nodes.publish.output.number)" },
  },
  "build-and-gates.json": {
    "start-build": { port: "out" },
    "build-gates": { port: "out" },
    "gates-fail": { port: "fail" },
    "gates-pass": { port: "pass" },
  },
  "debate.json": {
    open: { port: "out" },
    propose: { port: "out" },
    challenge: { port: "out" },
    agreed: { port: "yes" },
    reply: { port: "no", when: "edges.reply.traversals < 3" },
    deadlock: { port: "no", when: "edges.reply.traversals >= 3" },
    settled: { port: "answered" },
    unsettled: { port: "timeout" },
    stopped: { port: "error" },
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
    "conflicts-yes": { port: "yes" },
    "committer-branch": { port: "out" },
    "branch-update": { port: "out" },
    "update-merged": { port: "out" },
    "update-clean": { port: "yes" },
    "update-stuck": { port: "no" },
    "resolve-resolved": { port: "out" },
    "resolve-yes": { port: "yes" },
    "confirm-checks": { port: "out" },
    "resolve-no": { port: "no" },
    "checks-pass": { port: "pass" },
    "checks-fail": { port: "fail" },
    "behind-moved": { port: "out" },
    "moved-again": { port: "moved" },
    "moved-out": { port: "otherwise" },
    "moved-no": { port: "still" },
    "push-head": { port: "out" },
    "merge-ticket": { port: "out" },
    "ticket-yes": { port: "yes" },
    "run-tell": { port: "error" },
    "tell-unresolved-end-unresolved": { port: "out" },
    "tell-failed-end-checks-failed": { port: "out" },
    "tell-moving-end-moving": { port: "out" },
    "tell-end-not-merged": { port: "out" },
    "go-on-branch": { port: "no" },
    "on-branch-tell-stacked": { port: "yes" },
    "on-branch-ignore": { port: "no" },
    "tell-stacked-end-stacked": { port: "out" },
    "conflicts-stacked": { port: "no" },
    "head-stacked": { port: "out" },
    "stacked-sha": { port: "out" },
    "sha-merge": { port: "yes" },
    "ticket-restack": { port: "no" },
    "done-restack": { port: "out" },
    "restack-restacked": { port: "out" },
    "restacked-end-left": { port: "yes" },
    "restacked-merged": { port: "no" },
  },
  "pr-restack.json": {
    "start-pr": { port: "out" },
    "pr-mine": { port: "out" },
    "mine-retarget": { port: "yes" },
    "mine-end-not-mine": { port: "no" },
    "retarget-key": { port: "out" },
    "key-issue": { port: "yes" },
    "key-committer": { port: "no" },
    "issue-idle": { port: "out" },
    "idle-committer": { port: "yes" },
    "idle-end-its-run": { port: "no" },
    "committer-update": { port: "out" },
    "update-clean": { port: "out" },
    "clean-push": { port: "yes" },
    "clean-tell-pr": { port: "no" },
    "push-end-updated": { port: "out" },
    "tell-pr-bots": { port: "out" },
    "bots-note": { port: "yes" },
    "bots-end-person": { port: "no" },
    "note-to-todo": { port: "out" },
    "to-todo-end-sent-back": { port: "out" },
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
    "yes-retitled": { port: "yes" },
    "retitled-set-title": { port: "yes" },
    "retitled-to-todo": { port: "no" },
    "set-title-to-todo": { port: "out" },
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
  "fl0-research-to-tickets.json": {
    "ready-ask": { port: "out" },
    "ask-choice": { port: "answered" },
    "ask-skip": { port: "timeout" },
    "choice-start": { port: "progress" },
    "choice-not-progressed": { port: "decline" },
    "choice-skip": { port: "otherwise" },
    "skip-end-skipped": { port: "out" },
    "not-progressed-cancel-initiative": { port: "out" },
    "cancel-initiative-archive": { port: "out" },
    "archive-end-declined": { port: "out" },
    "start-initiative": { port: "out" },
    "initiative-board": { port: "out" },
    "board-plan": { port: "out" },
    "plan-ui": { port: "out" },
    "ui-install": { port: "yes" },
    "ui-tickets": { port: "no" },
    "install-round": { port: "out" },
    "round-design": { port: "yes" },
    "design-attach": { port: "out" },
    "attach-captions": { port: "out" },
    "captions-show": { port: "yes" },
    "show-show-chat": { port: "out" },
    "show-chat-pick-design": { port: "out" },
    "pick-design-picked": { port: "answered" },
    "pick-design-tickets": { port: "timeout" },
    redesign: { port: "redraw" },
    "picked-tickets": { port: "otherwise" },
    "tickets-create": { port: "yes" },
    "create-breakdown": { port: "out" },
    "breakdown-done": { port: "yes" },
    "done-tell": { port: "out" },
    "tell-end-tickets": { port: "out" },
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
    "run-failed": { port: "error" },
    "pr-open-yes": { port: "yes" },
    "pr-open-no": { port: "no" },
    "early-board": { port: "out" },
    "early-end": { port: "out" },
    "nothing-tell": { port: "yes" },
    "nothing-board": { port: "out" },
    "nothing-end": { port: "out" },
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
    "build-changed": { port: "out" },
    "changed-publish": { port: "pass" },
    "changed-nothing": { port: "fail" },
    "publish-review": { port: "out" },
    "review-verdict": { port: "out" },
    "review-fail": { port: "ticket-changes" },
    "review-out": { port: "otherwise" },
    "reviews-fail": { port: "code-changes" },
    "browser-fail": { port: "browser-changes" },
    "review-pass": { port: "approved" },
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
    "start-read-pr": { port: "out" },
    "read-pr-fetch": { port: "out" },
    "fetch-score": { port: "out" },
    "review-post": { port: "out" },
    "post-review-ok": { port: "out" },
    "review-pass": { port: "yes" },
    "review-pass-gpt": { port: "yes" },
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
    "review-changes": { port: "no" },
    "reviews-changes": { port: "no" },
    "web-no": { port: "no" },
    "post-browser-ok": { port: "out" },
    "browser-pass": { port: "yes" },
    "browser-changes": { port: "no" },
    "result-passed": { port: "yes" },
    "passed-yes": { port: "yes" },
    "passed-no": { port: "no" },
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
    "gate-retried": { port: "fail" },
    "gate-retry": { port: "no" },
    "gate-stop": { port: "yes" },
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

// A file's edge, in format 3 or 4.
type SavedEdge = { id: string; from: string | { port: string }; port?: string; when?: string }
const portIn = (e: SavedEdge | FlowEdge) => (typeof e.from === "string" ? (e as SavedEdge).port : e.from.port)
const rows = (edges: (SavedEdge | FlowEdge)[]) =>
  Object.fromEntries(edges.map(e => [e.id, { port: portIn(e), ...(e.when !== undefined && { when: e.when }) }]))

describe("the Flows in flows/", () => {
  it("has a table for every Flow", () => {
    expect(Object.keys(expected).sort()).toEqual(files)
  })

  it.each(files)("%s names each edge's port itself, with no redundant when, and parsing keeps both", file => {
    const raw = read(file) as { edges: SavedEdge[] }
    const flow = Flow.parse(raw)

    expect(raw.edges.map(e => [e.id, portIn(e)])).toEqual(Object.entries(expected[file]!).map(([id, row]) => [id, row.port]))
    expect(rows(flow.edges)).toEqual(expected[file])
    expect(rows(raw.edges)).toEqual(expected[file])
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
    expect(portsOf({ type })).toBe(PORTS[type])
  })

  it("gives no node type an error port, and the run only that one", () => {
    expect(Object.values(PORTS).flat().map(p => p.id)).not.toContain("error")
    expect(RUN_PORTS).toEqual([{ id: "error", kind: "out", label: "error" }])
  })

  it("names the kinds of the branching and timeout ports", () => {
    expect(PORTS.gate.map(p => p.kind)).toEqual(["branch", "branch"])
    expect(PORTS.human.map(p => p.kind)).toEqual(["out", "timeout"])
  })
})

describe("inPortsOf", () => {
  it("gives every node one way in, and a trigger none", () => {
    for (const type of NODE_TYPES) expect(inPortsOf({ type })).toEqual(type === "trigger" ? [] : ["in"])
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
        { id: "start-ok", from: { node: "start", port: "out" }, to: { node: "ok", port: "in" } },
        { id: "ok-yes", from: { node: "ok", port: "yes" }, to: { node: "say", port: "in" }, when: '$type(output) = "string"', guessed: true },
        { id: "say-end", from: { node: "say", port: "out" }, to: { node: "end", port: "in" } },
      ],
    }

    expect(validateFlow(flow)).toMatchObject({
      ok: true,
      warnings: [
        { path: "edges.ok-yes.from.port", message: "edge ok-yes: port guessed as yes; set its port to yes or no" },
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

describe("validating ports", () => {
  // A frozen Flow, so these tests hold however flows/bug-to-pr.json changes.
  const base = () => structuredClone(JSON.parse(readFileSync(new URL("./fixtures/bug-to-pr.json", import.meta.url), "utf8")))
  const issuesOf = (f: unknown) => {
    const result = validateFlow(f)

    return result.ok ? [] : result.issues
  }

  it("refuses a port its source's type lacks, naming the ones it has", () => {
    const f = base()
    f.edges.push({ id: "fix-yes", from: { node: "fix", port: "yes" }, to: { node: "gates", port: "in" } })
    f.edges.push({ id: "gates-no", from: { node: "gates", port: "no" }, to: { node: "pr", port: "in" } })

    expect(issuesOf(f)).toEqual([
      { path: "edges.fix-yes.from.port", message: 'no port "yes": agent has ports out' },
      { path: "edges.gates-no.from.port", message: 'no port "no": gate has ports pass, fail' },
    ])
  })

  it("refuses a way in its target lacks, and an edge that names no port", () => {
    const f = Flow.parse(base())
    const into = (to: object) => issuesOf({ ...f, edges: [...f.edges, { id: "odd", from: { node: "gates", port: "fail" }, to, maxTraversals: 1 }] })

    expect(into({ node: "fix", port: "side" })).toEqual([{ path: "edges.odd.to.port", message: 'no way in "side": agent has in' }])
    expect(into({ node: "fix" })).toEqual([{ path: `edges.${f.edges.length}.to.port`, message: expect.any(String) }])
  })

  it("refuses a failure edge from a node", () => {
    const f = base()
    f.edges.push({ id: "fix-failed", from: { node: "fix", port: "out" }, to: { node: "gates", port: "in" }, on: "failure", maxTraversals: 1 })

    expect(issuesOf(f)).toEqual([
      { path: "edges.fix-failed.on", message: "a node has no error port; give it a retry policy, or handle failures on the run's error port" },
    ])
  })

  it("refuses a run edge on a port other than error", () => {
    const f = base()
    f.edges.push({ id: "run-out", from: { node: "run", port: "out" }, to: { node: "fix", port: "in" } })
    expect(issuesOf(f)).toEqual([{ path: "edges.run-out.from.port", message: '"run" takes only error' }])

    const g = base()
    g.edges.push({ id: "run-any", from: { node: "run", port: "error" }, to: { node: "fix", port: "in" } })
    expect(issuesOf(g)).toEqual([])
    expect(isFailure(Flow.parse(g).edges.at(-1)!)).toBe(true)
  })

  it("accepts the run's error edge and a human's timeout edge", () => {
    const f = base()
    f.edges.push({ id: "run-err", from: { node: "run", port: "error" }, to: { node: "fix", port: "in" } }, { id: "ask-late", from: { node: "ask", port: "timeout" }, to: { node: "fix", port: "in" }, maxTraversals: 1 })

    expect(issuesOf(f)).toEqual([])
  })

  it("saves a parsed Flow with a port at both ends of every edge", () => {
    const f = base()
    f.edges.push({ id: "run-err", from: { node: "run", port: "error" }, to: { node: "fix", port: "in" } })
    const result = validateFlow(f)
    const saved = JSON.parse(JSON.stringify(result.ok && result.flow)) as { edges: Record<string, unknown>[] }

    expect(saved.edges).toHaveLength(f.edges.length)
    for (const edge of saved.edges) {
      expect(edge).toMatchObject({ from: { port: expect.any(String) }, to: { port: "in" } })
    }
    expect(saved.edges.at(-1)).toMatchObject({ id: "run-err", from: { node: "run", port: "error" } })
  })
})
