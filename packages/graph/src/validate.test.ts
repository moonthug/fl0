import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { issueTarget, validateFlow } from "./validate.ts"

const bugToPr = JSON.parse(readFileSync(new URL("../../../flows/bug-to-pr.json", import.meta.url), "utf8"))
const clone = () => structuredClone(bugToPr)

describe("retry", () => {
  const withRetry = (retry: unknown) => ({
    id: "r", name: "R", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "build", type: "agent", label: "Build", prompt: "go", output: {}, retry, x: 0, y: 0 },
    ],
    edges: [{ id: "s-b", from: "start", to: "build" }],
  })

  it.each([
    ["no attempts", { maxAttempts: 0 }, "maxAttempts"],
    ["a missing maxAttempts", { intervalSec: 1 }, "maxAttempts"],
    ["a negative interval", { maxAttempts: 2, intervalSec: -1 }, "intervalSec"],
  ])("rejects a retry with %s, naming the field", (_, retry, key) => {
    const result = validateFlow(withRetry(retry))

    expect(result.ok ? [] : result.issues.map(i => i.path)).toEqual([`nodes.1.retry.${key}`])
  })

  it("accepts a retry on an agent and fills in its defaults", () => {
    const result = validateFlow(withRetry({ maxAttempts: 3 }))

    expect(result.ok && result.flow.nodes[1]).toMatchObject({
      retry: { maxAttempts: 3, intervalSec: 5, backoffRate: 2, maxDelaySec: 300, on: ["agent:error_during_execution", "adapter"] },
    })
  })
})

describe("validateFlow", () => {
  it("accepts the bug-to-pr flow", () => {
    const result = validateFlow(bugToPr)

    expect(result.ok ? [] : result.issues).toEqual([])
  })

  it.each(["retry.back", "Retry", "1", "-retry", "retry back"])("rejects the edge id %j, naming the id rule", id => {
    const f = clone()
    f.edges.push({ id, from: "fix", to: "gates" })
    const at = f.edges.length - 1

    expect(validateFlow(f)).toMatchObject({
      ok: false,
      issues: [{ path: `edges.${at}.id`, message: expect.stringContaining("starting with a letter") }],
    })
  })

  it("accepts an edge with bend points, and rejects a point whose x is not a number", () => {
    const f = clone()
    f.edges.push({ id: "bent", from: "fix", to: "gates", points: [{ x: 10, y: 20 }] })
    expect(validateFlow(f)).toMatchObject({ ok: true })

    f.edges.at(-1).points = [{ x: "10", y: 20 }]
    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: `edges.${f.edges.length - 1}.points.0.x` }] })
  })

  it("accepts an edge id that follows the node id rule", () => {
    const f = clone()
    f.edges.push({ id: "retry-2", from: "fix", to: "gates" })

    expect(validateFlow(f).ok).toBe(true)
  })

  it.each([
    ["no schedule", undefined, /needs a schedule/],
    ["a malformed schedule", "every day at noon", /not a valid cron schedule/],
    ["an out-of-range field", "0 25 * * *", /not a valid cron schedule/],
  ])("rejects a cron trigger with %s", (_, cron, message) => {
    const f = clone()
    f.nodes.push({ id: "daily", type: "trigger", label: "Daily", source: "cron", ...(cron ? { cron } : {}), x: 0, y: 0 })
    f.edges.push({ id: "daily-fix", from: "daily", to: "fix" })

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "nodes.daily.cron", message: expect.stringMatching(message) }] })
  })

  it("accepts a cron trigger with a valid schedule", () => {
    const f = clone()
    f.nodes.push({ id: "daily", type: "trigger", label: "Daily", source: "cron", cron: "0 12 * * *", x: 0, y: 0 })
    f.edges.push({ id: "daily-fix", from: "daily", to: "fix" })

    expect(validateFlow(f).ok).toBe(true)
  })

  it("rejects an edge to an unknown node", () => {
    const f = clone()
    f.edges.push({ id: "bad", from: "fix", to: "nowhere" })

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "edges.bad.to" }] })
  })

  it("rejects a loop with no traversal limit", () => {
    const f = clone()
    delete f.edges.find((e: { id: string }) => e.id === "gates-fail").maxTraversals

    const result = validateFlow(f)
    const issues = result.ok ? [] : result.issues

    expect(issues.map(i => i.path).sort()).toEqual(["edges.fix-gates", "edges.gates-fail"])
    for (const issue of issues) {
      expect(issue.message).toContain("unbounded loop")
      expect(issue.message).not.toMatch(/\bpr\b|board-review/)
    }
  })

  describe("failure edges", () => {
    const issuesOf = (f: unknown) => {
      const result = validateFlow(f)

      return result.ok ? [] : result.issues
    }
    const triggerId = (f: { nodes: { id: string; type: string }[] }) => f.nodes.find(n => n.type === "trigger")!.id

    it("accepts a failure edge from a node and one from the run", () => {
      const f = clone()
      f.edges.push({ id: "fix-failed", from: "fix", to: "gates", on: "failure", maxTraversals: 1 })
      f.edges.push({ id: "run-failed", from: "run", to: "gates", on: "failure" })

      expect(issuesOf(f)).toEqual([])
    })

    it("rejects a failure edge from a trigger", () => {
      const f = clone()
      f.edges.push({ id: "start-failed", from: triggerId(f), to: "fix", on: "failure" })

      expect(issuesOf(f)).toEqual([{ path: "edges.start-failed.on", message: "a trigger cannot have failure edges" }])
    })

    it("rejects a success edge from the run", () => {
      const f = clone()
      f.edges.push({ id: "run-ok", from: "run", to: "fix" })

      expect(issuesOf(f)).toEqual([{ path: "edges.run-ok.on", message: 'an edge from "run" must be on failure' }])
    })

    it("rejects a second failure edge from the run", () => {
      const f = clone()
      f.edges.push({ id: "run-a", from: "run", to: "fix", on: "failure" }, { id: "run-b", from: "run", to: "gates", on: "failure" })

      expect(issuesOf(f)).toEqual([{ path: "edges.run-b.from", message: 'a flow can have only one failure edge from "run"' }])
    })

    describe("timeout edges", () => {
      const withHuman = () => {
        const f = clone()
        f.nodes.push({ id: "nudge", type: "human", label: "Ask", channels: [{ type: "ui" }], question: "Ship it?", timeoutMin: 30, x: 0, y: 0 })
        f.edges.push({ id: "fix-ask", from: "fix", to: "nudge", on: "failure", maxTraversals: 1 })

        return f
      }

      it("accepts a timeout edge from a human node", () => {
        const f = withHuman()
        f.edges.push({ id: "nudge-late", from: "nudge", to: "gates", on: "timeout" })

        expect(issuesOf(f)).toEqual([])
      })

      it.each([
        ["an agent", "fix"],
        ["a trigger", "trigger"],
        ["the run", "run"],
      ])("rejects a timeout edge from %s", (_name, from) => {
        const f = withHuman()
        const source = from === "trigger" ? triggerId(f) : from
        f.edges.push({ id: "late", from: source, to: "gates", on: "timeout" })

        expect(issuesOf(f)).toContainEqual({ path: "edges.late.on", message: "only a human node can have timeout edges" })
      })
    })

    it("rejects a node with the reserved id run", () => {
      const f = clone()
      f.nodes.push({ id: "run", type: "script", label: "Run", cmd: ["true"], x: 0, y: 0 })

      expect(issuesOf(f)).toEqual([{ path: "nodes.run", message: '"run" is reserved for the run\'s failure edge' }])
    })

    it("flags an unbounded loop through a failure edge", () => {
      const f = clone()
      f.edges.push({ id: "fix-retry", from: "fix", to: "fix", on: "failure" })

      expect(issuesOf(f)).toMatchObject([{ path: "edges.fix-retry", message: expect.stringContaining("unbounded loop") }])
    })

    it("lets a failed node's next node read its reason", () => {
      const f = clone()
      f.nodes.push({ id: "tell", type: "script", label: "Tell", cmd: ["echo", "{{nodes.fix.output.reason}}", "{{run.failure.kind}}"], x: 0, y: 0 })
      f.edges.push({ id: "fix-tell", from: "fix", to: "tell", on: "failure" })

      expect(issuesOf(f)).toEqual([])
    })
  })

  it("rejects an unbounded self-loop on its edge", () => {
    const f = clone()
    f.edges.push({ id: "fix-self", from: "fix", to: "fix" })

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "edges.fix-self", message: expect.stringContaining("through fix:") }] })
  })

  it("reports two separate unbounded loops separately", () => {
    const f = clone()
    delete f.edges.find((e: { id: string }) => e.id === "gates-fail").maxTraversals
    f.edges.push({ id: "board-back", from: "board-review", to: "pr" })
    const result = validateFlow(f)
    const issues = result.ok ? [] : result.issues

    expect(issues.map(i => i.path).sort()).toEqual(["edges.board-back", "edges.fix-gates", "edges.gates-fail", "edges.pr-board"])
    expect(issues.find(i => i.path === "edges.pr-board")!.message).toMatch(/through (pr, board-review|board-review, pr):/)
    expect(issues.find(i => i.path === "edges.fix-gates")!.message).not.toContain("pr")
  })

  it("rejects a skill that isn't in the given list, and skips the check without one", () => {
    const f = clone()
    f.nodes.find((n: { id: string }) => n.id === "fix").skills = ["tdd", "ghost"]

    expect(validateFlow(f, { skills: ["tdd"] })).toMatchObject({
      ok: false,
      issues: [{ path: "nodes.fix.skills", message: 'unknown skill "ghost"' }],
    })
    expect(validateFlow(f).ok).toBe(true)
  })

  it("rejects a guard pattern that isn't a valid regex", () => {
    const f = clone()
    f.policy.guard.push("git push (")

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: `policy.guard.${f.policy.guard.length - 1}` }] })
  })

  it("rejects a template that reads a node that does not exist", () => {
    const f = clone()
    f.nodes.find((n: { id: string }) => n.id === "fix").prompt = "Use {{nodes.ghost.output}}"

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "nodes.fix.prompt" }] })
  })

  it("rejects a branch name that reads a node's output", () => {
    const f = clone()
    f.workspace = { type: "worktree", branch: "fl0/{{nodes.triage.output.summary}}" }

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "workspace.branch" }] })
  })

  it("gives a flow without a workspace the shared folder", () => {
    const f = clone()
    delete f.workspace
    const result = validateFlow(f)

    expect(result.ok && result.flow.workspace).toEqual({ type: "shared" })
  })

  it("rejects invalid JSONata in an edge condition", () => {
    const f = clone()
    f.edges[0].when = "output = ("

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ message: expect.stringContaining("invalid JSONata") }] })
  })
})

describe("validateFlow with adapters", () => {
  // A stand-in catalogue shaped like real adapters: graph can't import @fl0/adapters.
  const adapters = {
    github: {
      ops: { openPullRequest: { input: z.object({ head: z.string().min(1), title: z.string().min(1), draft: z.stringbool().default(false) }) } },
      triggers: {},
    },
    itsaplan: {
      ops: { moveIssue: { input: z.object({ key: z.string(), state: z.enum(["backlog", "unstarted", "started", "completed", "canceled"]) }) } },
      triggers: { "issue.ready": { config: z.object({ project: z.string().min(1), intervalSec: z.coerce.number().positive().default(30) }) } },
    },
  }
  const flow = () => ({
    id: "t", name: "T", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "bug", type: "trigger", label: "Bug", source: "adapter", adapter: "itsaplan", event: "issue.ready", config: { project: "FL0" }, x: 0, y: 0 },
      { id: "move", type: "store", label: "Move", adapter: "itsaplan", op: "moveIssue", args: { key: "{{trigger.issue.key}}", state: "started" }, x: 0, y: 0 },
      { id: "pr", type: "store", label: "PR", adapter: "github", op: "openPullRequest", args: { head: "{{run.branch}}", title: "x" }, x: 0, y: 0 },
    ],
    edges: [{ id: "a", from: "bug", to: "move" }, { id: "b", from: "move", to: "pr" }],
  })
  const issues = (f: unknown) => {
    const result = validateFlow(f, { adapters })

    return result.ok ? [] : result.issues
  }
  const node = (f: ReturnType<typeof flow>, id: string) => f.nodes.find(n => n.id === id) as Record<string, any>

  it("accepts store and trigger nodes that match their adapters", () => {
    expect(issues(flow())).toEqual([])
  })

  it("catches a bad op name, and a bad adapter name", () => {
    const f = flow()
    node(f, "pr").op = "openPR"
    node(f, "move").adapter = "jira"

    expect(issues(f)).toEqual([
      { path: "nodes.move.adapter", message: 'unknown adapter "jira"; known: github, itsaplan' },
      { path: "nodes.pr.op", message: 'github has no op "openPR"; it has: openPullRequest' },
    ])
  })

  it("parses literal args against the op's input, and leaves templated ones to the run", () => {
    const f = flow()
    node(f, "move").args = { key: "{{trigger.issue.key}}", column: "In Review" }
    node(f, "pr").args = { head: "{{run.branch}}", title: "x", draft: "maybe" }

    expect(issues(f)).toEqual([
      { path: "nodes.move.args.column", message: 'unknown arg "column"; takes: key, state' },
      { path: "nodes.move.args.state", message: 'missing arg "state"' },
      { path: "nodes.pr.args.draft", message: expect.any(String) },
    ])
  })

  it("checks an adapter trigger's event and config", () => {
    const badEvent = flow()
    node(badEvent, "bug").event = "issue.readied"
    const badConfig = flow()
    node(badConfig, "bug").config = { intervalSec: "-5" }

    expect(issues(badEvent)).toEqual([{ path: "nodes.bug.event", message: 'itsaplan has no trigger "issue.readied"; it has: issue.ready' }])
    expect(issues(badConfig).map(i => i.path)).toEqual(["nodes.bug.config.project", "nodes.bug.config.intervalSec"])
  })

  it("skips adapter checks when no catalogue is given, as in the browser", () => {
    const f = flow()
    node(f, "pr").op = "openPR"

    expect(validateFlow(f).ok).toBe(true)
  })
})

describe("human channels", () => {
  const withAsk = (ask: Record<string, unknown>) => ({
    id: "h", name: "H", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "ask", type: "human", label: "Ask", question: "Ship?", timeoutMin: 30, x: 0, y: 0, ...ask },
    ],
    edges: [{ id: "s-a", from: "start", to: "ask" }],
  })
  const channelsOf = (result: ReturnType<typeof validateFlow>) => (result.ok ? result.flow.nodes.find(n => n.type === "human") as Record<string, unknown> : undefined)
  const adapters = {
    matrix: { ops: {}, triggers: {}, channels: { matrix: { config: z.object({ room: z.string().min(1) }) } } },
  }
  const issues = (f: unknown, context = {}) => {
    const result = validateFlow(f, context)

    return result.ok ? [] : result.issues
  }

  it.each(["ui", "telegram"])("reads the old channel %s as a one-channel list", type => {
    const ask = channelsOf(validateFlow(withAsk({ channel: type })))

    expect(ask).toMatchObject({ channels: [{ type }] })
    expect(ask).not.toHaveProperty("channel")
  })

  it("takes several channels, each with its own config", () => {
    expect(channelsOf(validateFlow(withAsk({ channels: [{ type: "ui" }, { type: "matrix", room: "{{trigger.room}}" }] })))).toMatchObject({
      channels: [{ type: "ui" }, { type: "matrix", room: "{{trigger.room}}" }],
    })
  })

  it("rejects an empty list of channels", () => {
    expect(issues(withAsk({ channels: [] })).map(i => i.path)).toEqual(["nodes.1.channels"])
  })

  it("rejects a channel type listed twice", () => {
    expect(issues(withAsk({ channels: [{ type: "ui" }, { type: "ui" }] }))).toEqual([{ path: "nodes.1.channels.1.type", message: 'channel type "ui" is listed twice' }])
  })

  it("reports a channel type no adapter provides, when the adapters are known", () => {
    const f = withAsk({ channels: [{ type: "ui" }, { type: "telegram" }] })

    expect(issues(f, { adapters })).toEqual([{ path: "nodes.ask.channels.1.type", message: 'unknown channel "telegram"; known: ui, matrix' }])
    expect(issues(f)).toEqual([])
  })

  it("checks a known channel's literal config, and leaves templated config to the run", () => {
    expect(issues(withAsk({ channels: [{ type: "matrix", room: "{{trigger.room}}" }] }), { adapters })).toEqual([])
    expect(issues(withAsk({ channels: [{ type: "matrix" }] }), { adapters })).toEqual([{ path: "nodes.ask.channels.0.room", message: 'missing config "room"' }])
    expect(issues(withAsk({ channels: [{ type: "ui", room: "x" }] }), { adapters })).toEqual([{ path: "nodes.ask.channels.0.room", message: 'unknown config "room"; takes: ' }])
  })

  it("reports an unknown reference in a channel's config", () => {
    expect(issues(withAsk({ channels: [{ type: "ui" }, { type: "matrix", room: "{{nodes.nope.output}}" }] }))).toEqual([{ path: "nodes.ask.channels.1.room", message: "unknown reference {{nodes.nope.output}}" }])
  })
})

describe("issueTarget", () => {
  it("maps node and edge paths to their target", () => {
    expect(issueTarget("nodes.fix.prompt")).toEqual({ kind: "node", id: "fix" })
    expect(issueTarget("nodes.fix")).toEqual({ kind: "node", id: "fix" })
    expect(issueTarget("edges.gates-fail.when")).toEqual({ kind: "edge", id: "gates-fail" })
  })

  it("passes an array index through for the caller to resolve", () => {
    expect(issueTarget("nodes.3.type")).toEqual({ kind: "node", id: "3" })
  })

  it("gives nothing for Flow-level paths", () => {
    for (const path of ["nodes", "edges", "workspace.branch", "policy.guard.0", "id", ""]) {
      expect(issueTarget(path)).toBeUndefined()
    }
  })
})
