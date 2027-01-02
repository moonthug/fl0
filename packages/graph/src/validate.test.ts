import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { Flow, Id, portsOf, type FlowNode } from "./schema.ts"
import { renderOptions } from "./templates.ts"
import { ended } from "./testing.ts"
import { issueTarget, loopsOf, subflowProblems, validateFlow as validateAsIs } from "./validate.ts"

// A frozen Flow, so these tests hold however flows/bug-to-pr.json changes.
const bugToPr = JSON.parse(readFileSync(new URL("./fixtures/bug-to-pr.json", import.meta.url), "utf8"))
const clone = () => structuredClone(bugToPr)

// Most of these tests are about something else, so their Flows get an End wherever a branch stops.
const validateFlow: typeof validateAsIs = (input, context) => validateAsIs(ended(input), context)

describe("retry", () => {
  const withRetry = (retry: unknown) => ({
    id: "r", name: "R", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "build", type: "agent", label: "Build", prompt: "go", output: {}, retry, x: 0, y: 0 },
    ],
    edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }],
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

describe("decisions", () => {
  const withDecision = (decision: Record<string, unknown>) => ({
    id: "d", name: "D", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "pick", type: "decision", label: "Pick", x: 0, y: 0, ...decision },
    ],
    edges: [{ id: "s-p", from: { node: "start", port: "out" }, to: { node: "pick", port: "in" } }],
  })

  it.each([
    ["no rubric", { mode: "judge" }],
    ["a blank rubric", { mode: "judge", rubric: "  " }],
  ])("rejects a judge decision with %s", (_, decision) => {
    expect(validateFlow(withDecision(decision))).toMatchObject({
      ok: false,
      issues: [{ path: "nodes.pick.rubric", message: "a judge decision needs a rubric to choose by" }],
    })
  })

  it("accepts a judge decision with a rubric", () => {
    const result = validateFlow(withDecision({ mode: "judge", rubric: "Is {{trigger.title}} small?" }))

    expect(result.ok ? [] : result.issues).toEqual([])
  })
})

describe("validateFlow", () => {
  it("accepts the bug-to-pr flow", () => {
    const result = validateFlow(bugToPr)

    expect(result.ok ? [] : result.issues).toEqual([])
  })

  it.each(["retry.back", "Retry", "1", "-retry", "retry back"])("rejects the edge id %j, naming the id rule", id => {
    const f = clone()
    f.edges.push({ id, from: { node: "fix", port: "out" }, to: { node: "gates", port: "in" } })
    const at = f.edges.length - 1

    expect(validateFlow(f)).toMatchObject({
      ok: false,
      issues: [{ path: `edges.${at}.id`, message: expect.stringContaining("starting with a letter") }],
    })
  })

  it("accepts an edge with bend points, and rejects a point whose x is not a number", () => {
    const f = clone()
    f.edges.push({ id: "bent", from: { node: "fix", port: "out" }, to: { node: "gates", port: "in" }, points: [{ x: 10, y: 20 }] })
    expect(validateFlow(f)).toMatchObject({ ok: true })

    f.edges.at(-1).points = [{ x: "10", y: 20 }]
    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: `edges.${f.edges.length - 1}.points.0.x` }] })
  })

  it("accepts an edge id that follows the node id rule", () => {
    const f = clone()
    f.edges.push({ id: "retry-2", from: { node: "fix", port: "out" }, to: { node: "gates", port: "in" } })

    expect(validateFlow(f).ok).toBe(true)
  })

  it.each([
    ["no schedule", undefined, /needs a schedule/],
    ["a malformed schedule", "every day at noon", /not a valid cron schedule/],
    ["an out-of-range field", "0 25 * * *", /not a valid cron schedule/],
  ])("rejects a cron trigger with %s", (_, cron, message) => {
    const f = clone()
    f.nodes.push({ id: "daily", type: "trigger", label: "Daily", source: "cron", ...(cron ? { cron } : {}), x: 0, y: 0 })
    f.edges.push({ id: "daily-fix", from: { node: "daily", port: "out" }, to: { node: "fix", port: "in" } })

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "nodes.daily.cron", message: expect.stringMatching(message) }] })
  })

  it("accepts a cron trigger with a valid schedule", () => {
    const f = clone()
    f.nodes.push({ id: "daily", type: "trigger", label: "Daily", source: "cron", cron: "0 12 * * *", x: 0, y: 0 })
    f.edges.push({ id: "daily-fix", from: { node: "daily", port: "out" }, to: { node: "fix", port: "in" } })

    expect(validateFlow(f).ok).toBe(true)
  })

  it("accepts a cron trigger with a catch-up window, but not one of zero minutes", () => {
    const f = clone()
    f.nodes.push({ id: "daily", type: "trigger", label: "Daily", source: "cron", cron: "0 12 * * *", catchupMin: 120, x: 0, y: 0 })
    f.edges.push({ id: "daily-fix", from: { node: "daily", port: "out" }, to: { node: "fix", port: "in" } })
    expect(validateFlow(f)).toMatchObject({ ok: true, flow: { nodes: expect.arrayContaining([expect.objectContaining({ id: "daily", catchupMin: 120 })]) } })

    f.nodes.at(-1)!.catchupMin = 0
    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: `nodes.${f.nodes.length - 1}.catchupMin` }] })
  })

  it("accepts a trigger's overlap, but only a known one", () => {
    const f = clone()
    f.nodes.push({ id: "daily", type: "trigger", label: "Daily", source: "cron", cron: "0 12 * * *", overlap: "queueLatest", x: 0, y: 0 })
    f.edges.push({ id: "daily-fix", from: { node: "daily", port: "out" }, to: { node: "fix", port: "in" } })
    expect(validateFlow(f)).toMatchObject({ ok: true, flow: { nodes: expect.arrayContaining([expect.objectContaining({ id: "daily", overlap: "queueLatest" })]) } })

    f.nodes.at(-1)!.overlap = "bogus"
    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: `nodes.${f.nodes.length - 1}.overlap` }] })
  })

  it("rejects an edge to an unknown node", () => {
    const f = clone()
    f.edges.push({ id: "bad", from: { node: "fix", port: "out" }, to: { node: "nowhere", port: "in" } })

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "edges.bad.to.node" }] })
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

    it("accepts the run's error edge", () => {
      const f = clone()
      f.edges.push({ id: "run-failed", from: { node: "run", port: "error" }, to: { node: "gates", port: "in" } })

      expect(issuesOf(f)).toEqual([])
    })

    it("rejects an error edge from a trigger", () => {
      const f = clone()
      f.edges.push({ id: "start-failed", from: { node: triggerId(f), port: "error" }, to: { node: "fix", port: "in" } })

      expect(issuesOf(f)).toEqual([{ path: "edges.start-failed.from.port", message: 'no port "error": trigger has ports out' }])
    })

    it("rejects a second error edge from the run", () => {
      const f = clone()
      f.edges.push({ id: "run-a", from: { node: "run", port: "error" }, to: { node: "fix", port: "in" } }, { id: "run-b", from: { node: "run", port: "error" }, to: { node: "gates", port: "in" } })

      expect(issuesOf(f)).toEqual([{ path: "edges.run-b.from.node", message: 'a flow can have only one error edge from "run"' }])
    })

    describe("timeout edges", () => {
      const withHuman = () => {
        const f = clone()
        f.nodes.push({ id: "nudge", type: "human", label: "Ask", channels: [{ type: "ui" }], question: "Ship it?", timeoutMin: 30, x: 0, y: 0 })
        f.edges.push({ id: "fix-ask", from: { node: "fix", port: "out" }, to: { node: "nudge", port: "in" } })

        return f
      }

      it("accepts a timeout edge from a human node", () => {
        const f = withHuman()
        f.edges.push({ id: "nudge-late", from: { node: "nudge", port: "timeout" }, to: { node: "gates", port: "in" } })

        expect(issuesOf(f)).toEqual([])
      })

      it.each([
        ["an agent", "fix", 'no port "timeout": agent has ports out'],
        ["a trigger", "trigger", 'no port "timeout": trigger has ports out'],
        ["the run", "run", '"run" takes only error'],
      ])("rejects a timeout edge from %s", (_name, from, message) => {
        const f = withHuman()
        const source = from === "trigger" ? triggerId(f) : from
        f.edges.push({ id: "late", from: { node: source, port: "timeout" }, to: { node: "gates", port: "in" } })

        expect(issuesOf(f)).toContainEqual({ path: "edges.late.from.port", message })
      })
    })

    it("rejects a node with the reserved id run", () => {
      const f = clone()
      f.nodes.push({ id: "run", type: "script", label: "Run", cmd: ["true"], x: 0, y: 0 })

      // An edge out of it would read as the run's, so this one is left a dead end as well.
      expect(issuesOf(f)).toContainEqual({ path: "nodes.run", message: '"run" is reserved for the run\'s error edge' })
    })

    it("lets the run's error edge read a failed node's reason", () => {
      const f = clone()
      f.nodes.push({ id: "tell", type: "script", label: "Tell", cmd: ["echo", "{{nodes.fix.output.reason}}", "{{run.failure.kind}}"], x: 0, y: 0 })
      f.edges.push({ id: "run-tell", from: { node: "run", port: "error" }, to: { node: "tell", port: "in" } })

      expect(issuesOf(f)).toEqual([])
    })
  })

  it("rejects an unbounded self-loop on its edge", () => {
    const f = clone()
    f.edges.push({ id: "fix-self", from: { node: "fix", port: "out" }, to: { node: "fix", port: "in" } })

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "edges.fix-self", message: expect.stringContaining("through fix:") }] })
  })

  it("reports two separate unbounded loops separately", () => {
    const f = clone()
    delete f.edges.find((e: { id: string }) => e.id === "gates-fail").maxTraversals
    f.edges.push({ id: "board-back", from: { node: "board-review", port: "out" }, to: { node: "pr", port: "in" } })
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

  it("rejects an agent's model that reads a node that does not exist", () => {
    const f = clone()
    f.nodes.find((n: { id: string }) => n.id === "fix").model = "{{nodes.ghost.output.stdout}}"

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "nodes.fix.model", message: "unknown reference {{nodes.ghost.output.stdout}}" }] })
  })

  it("takes a Run title made from the trigger and the Run's id, and rejects one that reads a Node", () => {
    const f = { ...clone(), runTitle: "{{trigger.anything}} {{run.id}}" }
    expect(validateFlow(f)).toMatchObject({ ok: true, flow: { runTitle: f.runTitle } })

    f.runTitle = "{{nodes.triage.output.summary}}"
    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "runTitle", message: "a Run's title can only use {{trigger.…}} and {{run.id}}, not {{nodes.triage.output.summary}}" }] })
  })

  it("rejects a branch name that reads a node's output", () => {
    const f = clone()
    f.workspace = { type: "worktree", branch: "fl0/{{nodes.triage.output.summary}}" }

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "workspace.branch" }] })
  })

  it("rejects a base branch that reads a node's output", () => {
    const f = clone()
    f.workspace = { type: "worktree", branch: "fl0/{{trigger.issue.key}}", base: "{{nodes.triage.output.summary}}" }

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "workspace.base" }] })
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
    edges: [{ id: "a", from: { node: "bug", port: "out" }, to: { node: "move", port: "in" } }, { id: "b", from: { node: "move", port: "out" }, to: { node: "pr", port: "in" } }],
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

describe("retried store nodes", () => {
  const op = (effect?: string) => ({ input: z.object({}), ...(effect && { effect }) })
  const adapters = { chat: { ops: { post: op("write"), say: op("keyed"), read: op("read"), set: op("idempotent"), old: op() }, triggers: {} } }
  const flow = (opName: string, retry?: unknown) => ({
    id: "t", name: "T", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "send", type: "store", label: "Send", adapter: "chat", op: opName, ...(retry !== undefined && { retry }), x: 0, y: 0 },
    ],
    edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "send", port: "in" } }],
  })
  const warnings = (f: unknown) => {
    const result = validateFlow(f, { adapters })
    if (!result.ok) throw new Error(JSON.stringify(result.issues))
    return result.warnings.map(w => w.message)
  }
  const retry = { maxAttempts: 3 }

  it("warns when the op may repeat its side effect because it isn't keyed", () => {
    expect(warnings(flow("post", retry))).toEqual(["send: retried, but chat.post may repeat its side effect; it isn't keyed"])
  })

  it("warns when the op declares no effect", () => {
    expect(warnings(flow("old", retry))).toEqual(["send: retried, but chat.old declares no effect"])
  })

  it("doesn't warn for a keyed, idempotent or read op, or a node without retry", () => {
    expect([...warnings(flow("say", retry)), ...warnings(flow("set", retry)), ...warnings(flow("read", retry)), ...warnings(flow("post"))]).toEqual([])
  })

  it("doesn't warn when retry allows only one attempt", () => {
    expect(warnings(flow("post", { maxAttempts: 1 }))).toEqual([])
  })
})

describe("human channels", () => {
  const withAsk = (ask: Record<string, unknown>) => ({
    id: "h", name: "H", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "ask", type: "human", label: "Ask", question: "Ship?", timeoutMin: 30, x: 0, y: 0, ...ask },
    ],
    edges: [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }],
  })
  const channelsOf = (result: ReturnType<typeof validateFlow>) => (result.ok ? result.flow.nodes.find(n => n.type === "human") as Record<string, unknown> : undefined)
  const adapters = {
    rocketchat: { ops: {}, triggers: {}, channels: { rocketchat: { config: z.object({ room: z.string().min(1) }) } } },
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
    expect(channelsOf(validateFlow(withAsk({ channels: [{ type: "ui" }, { type: "rocketchat", room: "{{trigger.room}}" }] })))).toMatchObject({
      channels: [{ type: "ui" }, { type: "rocketchat", room: "{{trigger.room}}" }],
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

    expect(issues(f, { adapters })).toEqual([{ path: "nodes.ask.channels.1.type", message: 'unknown channel "telegram"; known: ui, rocketchat' }])
    expect(issues(f)).toEqual([])
  })

  it("checks a known channel's literal config, and leaves templated config to the run", () => {
    expect(issues(withAsk({ channels: [{ type: "rocketchat", room: "{{trigger.room}}" }] }), { adapters })).toEqual([])
    expect(issues(withAsk({ channels: [{ type: "rocketchat" }] }), { adapters })).toEqual([{ path: "nodes.ask.channels.0.room", message: 'missing config "room"' }])
    expect(issues(withAsk({ channels: [{ type: "ui", room: "x" }] }), { adapters })).toEqual([{ path: "nodes.ask.channels.0.room", message: 'unknown config "room"; takes: ' }])
  })

  it("reports an unknown reference in a channel's config", () => {
    expect(issues(withAsk({ channels: [{ type: "ui" }, { type: "rocketchat", room: "{{nodes.nope.output}}" }] }))).toEqual([{ path: "nodes.ask.channels.1.room", message: "unknown reference {{nodes.nope.output}}" }])
  })
})

describe("human answer options", () => {
  const withOptions = (options: unknown) => ({
    id: "h", name: "H", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "ask", type: "human", label: "Ask", question: "Ship?", channels: [{ type: "ui" }], timeoutMin: 30, x: 0, y: 0, options },
    ],
    edges: [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } }],
  })
  const issues = (f: unknown) => {
    const result = validateFlow(f)

    return result.ok ? [] : result.issues
  }

  it("takes a choice and a form", () => {
    const choice = { kind: "choice", choices: ["yes", "no"] }
    const form = { kind: "form", fields: [{ name: "env", label: "Env", choices: ["dev", "prod"] }, { name: "note", label: "Note" }] }

    for (const options of [choice, form]) {
      const result = validateFlow(withOptions(options))
      expect(result.ok && result.flow.nodes[1]).toMatchObject({ options })
    }
  })

  it("rejects an empty choice list, a duplicate choice and a duplicate field name", () => {
    expect(issues(withOptions({ kind: "choice", choices: [] })).map(i => i.path)).toEqual(["nodes.1.options.choices"])
    expect(issues(withOptions({ kind: "choice", choices: ["a", "a"] }))).toEqual([{ path: "nodes.1.options.choices.1", message: 'choice "a" is listed twice' }])
    expect(issues(withOptions({ kind: "form", fields: [{ name: "x", label: "X" }, { name: "x", label: "Y" }] }))).toEqual([{ path: "nodes.1.options.fields.1.name", message: 'field "x" is listed twice' }])
  })

  it("reports an unknown reference in a choice or label where it sits", () => {
    expect(issues(withOptions({ kind: "choice", choices: ["ok", "{{nodes.nope.output}}"] }))).toEqual([{ path: "nodes.ask.options.choices.1", message: "unknown reference {{nodes.nope.output}}" }])
    expect(issues(withOptions({ kind: "form", fields: [{ name: "env", label: "{{nodes.nope.output}}", choices: ["a", "{{nodes.gone.output}}"] }] }))).toEqual([
      { path: "nodes.ask.options.fields.0.label", message: "unknown reference {{nodes.nope.output}}" },
      { path: "nodes.ask.options.fields.0.choices.1", message: "unknown reference {{nodes.gone.output}}" },
    ])
  })

  it("takes a field value template, checks its reference, and refuses a literal value outside the field's choices", () => {
    expect(issues(withOptions({ kind: "form", fields: [{ name: "title", label: "Title", value: "{{trigger.title}}" }] }))).toEqual([])
    expect(issues(withOptions({ kind: "form", fields: [{ name: "title", label: "Title", value: "{{nodes.nope.output.title}}" }] }))).toEqual([
      { path: "nodes.ask.options.fields.0.value", message: "unknown reference {{nodes.nope.output.title}}" },
    ])
    expect(issues(withOptions({ kind: "form", fields: [{ name: "go", label: "Go?", choices: ["yes", "no"], value: "maybe" }] }))).toEqual([
      { path: "nodes.1.options.fields.0.value", message: 'value "maybe" is not one of the choices' },
    ])
    expect(issues(withOptions({ kind: "form", fields: [{ name: "go", label: "Go?", choices: ["yes", "no"], value: "yes" }] }))).toEqual([])
    expect(issues(withOptions({ kind: "form", fields: [{ name: "go", label: "Go?", choices: ["{{trigger.go}}", "no"], value: "yes" }] }))).toEqual([])
  })
})

describe("renderOptions", () => {
  it("renders every choice and label, but not field names", () => {
    const data = { trigger: { a: "A", b: "B" } }

    expect(renderOptions({ kind: "choice", choices: ["{{trigger.a}}", "x"] }, data)).toEqual({ kind: "choice", choices: ["A", "x"] })
    expect(renderOptions({ kind: "form", fields: [{ name: "{{trigger.a}}", label: "{{trigger.b}}", choices: ["{{trigger.a}}"] }, { name: "n", label: "N" }] }, data))
      .toEqual({ kind: "form", fields: [{ name: "{{trigger.a}}", label: "B", choices: ["A"] }, { name: "n", label: "N" }] })
    expect(renderOptions(undefined, data)).toBeUndefined()
  })

  it("drops choices that render empty or the same as an earlier one", () => {
    const data = { trigger: { a: "A", none: "" } }

    expect(renderOptions({ kind: "choice", choices: ["{{trigger.a}}", "A", "{{trigger.none}}", "B"] }, data)).toEqual({ kind: "choice", choices: ["A", "B"] })
    expect(renderOptions({ kind: "form", fields: [{ name: "x", label: "X", choices: ["{{trigger.none}}"] }] }, data)).toEqual({ kind: "form", fields: [{ name: "x", label: "X", choices: [] }] })
  })

  it("renders a field's value, and drops a choice field's value that isn't one of its rendered choices", () => {
    const data = { trigger: { t: "Fix login", yes: "yes" } }

    expect(renderOptions({ kind: "form", fields: [{ name: "title", label: "Title", value: "{{trigger.t}}" }, { name: "go", label: "Go", choices: ["yes", "no"], value: "{{trigger.yes}}" }] }, data))
      .toEqual({ kind: "form", fields: [{ name: "title", label: "Title", value: "Fix login" }, { name: "go", label: "Go", choices: ["yes", "no"], value: "yes" }] })
    expect(renderOptions({ kind: "form", fields: [{ name: "go", label: "Go", choices: ["yes", "no"], value: "{{trigger.t}}" }] }, data))
      .toEqual({ kind: "form", fields: [{ name: "go", label: "Go", choices: ["yes", "no"] }] })
  })
})

describe("issueTarget", () => {
  it("maps node and edge paths to their target", () => {
    expect(issueTarget("nodes.fix.prompt")).toEqual({ kind: "node", id: "fix" })
    expect(issueTarget("nodes.fix")).toEqual({ kind: "node", id: "fix" })
    expect(issueTarget("edges.gates-fail.when")).toEqual({ kind: "edge", id: "gates-fail" })
  })

  it("gives back the full id of every edge a valid Flow can have", () => {
    const flowsDir = new URL("../../../flows/", import.meta.url)
    const fromFlows = readdirSync(flowsDir).filter(f => f.endsWith(".json"))
      .flatMap(f => (JSON.parse(readFileSync(new URL(f, flowsDir), "utf8")) as { edges: { id: string }[] }).edges.map(e => e.id))

    expect(fromFlows.length).toBeGreaterThan(0)
    for (const id of ["a", "retry-back", "gates-fail-2", "x1-y2", "a-", ...fromFlows]) {
      expect(Id.safeParse(id).success, id).toBe(true)
      expect(issueTarget(`edges.${id}.when`)).toEqual({ kind: "edge", id })
      expect(issueTarget(`edges.${id}`)).toEqual({ kind: "edge", id })
    }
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

describe("an End", () => {
  const withEnd = (end: Record<string, unknown>, edges: unknown[] = []) => ({
    id: "e", name: "E", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "done", type: "end", label: "Done", x: 0, y: 0, ...end },
      { id: "after", type: "script", label: "After", cmd: ["true"], x: 0, y: 0 },
    ],
    edges: [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }, ...edges],
  })

  it("defaults its outcome to succeeded, with no reason", () => {
    const result = validateFlow(withEnd({}))

    expect(result.ok && result.flow.nodes[1]).toEqual({ id: "done", type: "end", label: "Done", x: 0, y: 0, join: "any", outcome: "succeeded" })
  })

  it("refuses an edge out of it", () => {
    const result = validateFlow(withEnd({}, [{ id: "d-a", from: { node: "done", port: "out" }, to: { node: "after", port: "in" } }]))

    expect(result.ok ? [] : result.issues).toContainEqual({ path: "edges.d-a.from.node", message: "an End has no way out" })
  })

  it("checks the template references in its reason", () => {
    const result = validateFlow(withEnd({ outcome: "failed", reason: "{{nodes.nope.output}} broke" }))

    expect(result.ok ? [] : result.issues).toEqual([{ path: "nodes.done.reason", message: "unknown reference {{nodes.nope.output}}" }])
  })

  it("accepts a reason that reads a node that exists", () => {
    expect(validateFlow(withEnd({ outcome: "failed", reason: "{{nodes.start.output.why}}" })).ok).toBe(true)
  })
})

describe("a dead end", () => {
  const flow = (edges: unknown[]) => ({
    id: "d", name: "D", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "work", type: "script", label: "Work", cmd: ["true"], x: 0, y: 0 },
      { id: "done", type: "end", label: "Done", x: 0, y: 0 },
    ],
    edges: [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }, ...edges],
  })

  it("is refused on a node other than an End with no edges out", () => {
    expect(validateAsIs(flow([]))).toEqual({ ok: false, issues: [{ path: "nodes.work", message: "work has nowhere to go; add an End" }] })
  })

  it("is not refused on an End", () => {
    expect(validateAsIs(flow([{ id: "w-d", from: { node: "work", port: "out" }, to: { node: "done", port: "in" } }]))).toMatchObject({ ok: true, warnings: [] })
  })
})

describe("subflow input references", () => {
  const withSub = (sub: Record<string, unknown>) => ended({
    id: "t", name: "T", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "sub", type: "subflow", label: "Sub", flow: "run-checks", x: 0, y: 0, ...sub },
    ],
    edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "sub", port: "in" } }],
  })
  const issues = (f: unknown) => {
    const result = validateFlow(f)

    return result.ok ? [] : result.issues
  }

  it("lets input read the item and its index when the node has each", () => {
    expect(issues(withSub({ each: "trigger.files", input: { path: "{{item.path}}", at: "{{index}}", by: "{{trigger.user}}" } }))).toEqual([])
  })

  it("reports an unknown reference in input, and an item without each", () => {
    expect(issues(withSub({ input: { path: "{{item.path}}", from: "{{nodes.nope.output}}" } }))).toEqual([
      { path: "nodes.sub.input.path", message: "unknown reference {{item.path}}" },
      { path: "nodes.sub.input.from", message: "unknown reference {{nodes.nope.output}}" },
    ])
  })

  it("takes concurrency and toleratedFailures with each", () => {
    expect(issues(withSub({ each: "trigger.files", concurrency: 2, toleratedFailures: 3 }))).toEqual([])
    expect(issues(withSub({ each: "trigger.files", toleratedFailures: "20%" }))).toEqual([])
  })

  it("reports concurrency or toleratedFailures without each", () => {
    expect(issues(withSub({ concurrency: 2, toleratedFailures: 1 }))).toEqual([
      { path: "nodes.sub.concurrency", message: "sub: concurrency only works with each" },
      { path: "nodes.sub.toleratedFailures", message: "sub: toleratedFailures only works with each" },
    ])
  })

  it("reports a tolerated percentage over 100%", () => {
    expect(issues(withSub({ each: "trigger.files", toleratedFailures: "150%" }))).toEqual([
      { path: "nodes.sub.toleratedFailures", message: "sub: toleratedFailures can't be over 100%" },
    ])
  })
})

describe("subflowProblems", () => {
  const flowOf = (id: string, nodes: unknown[], workspace?: unknown) => Flow.parse({
    id, name: id, version: 1, policy: { budgetUsd: 1 }, ...(workspace !== undefined && { workspace }),
    nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 }, ...nodes],
    edges: [],
  })
  const sub = (fields: Record<string, unknown>) => ({ id: "sub", type: "subflow", label: "Sub", flow: "child", each: "trigger.items", x: 0, y: 0, ...fields })

  it("refuses concurrency over 1 on a child that works in its parent's workspace", () => {
    const child = flowOf("child", [], { type: "inherit" })

    expect(subflowProblems([flowOf("parent", [sub({ concurrency: 2 })]), child])).toEqual([
      { path: "parent nodes.sub.concurrency", message: `"child" works in its parent's workspace, so its child Runs can't go side by side` },
    ])
    expect(subflowProblems([flowOf("parent", [sub({ concurrency: 1 })]), child])).toEqual([])
  })

  it("lets a child with its own workspace go side by side", () => {
    expect(subflowProblems([flowOf("parent", [sub({ concurrency: 4 })]), flowOf("child", [])])).toEqual([])
  })
})

describe("reference field paths and reachability", () => {
  const PLAN_OUTPUT = { type: "object", properties: { summary: { type: "string" }, files: { type: "object", properties: { added: { type: "array", items: { type: "object", properties: { path: { type: "string" } } } } } } } }
  const node = (id: string, fields: Record<string, unknown>) => ({ id, label: id, x: 0, y: 0, ...fields })
  const agent = (id: string, prompt: string, output: unknown = {}) => node(id, { type: "agent", prompt, output })
  const start = node("start", { type: "trigger", source: "manual" })
  // Each edge leaves on its source's default port.
  const portFrom = (id: string, nodes: unknown[]) => (id === "run" ? "error" : portsOf(([start, ...nodes] as FlowNode[]).find(n => n.id === id)!)[0]!.id)
  const flowOf = (nodes: unknown[], edges: [string, string, Record<string, unknown>?][]) => ({
    id: "f", name: "F", version: 1, policy: { budgetUsd: 1 },
    nodes: [start, ...nodes],
    edges: edges.map(([from, to, rest]) => ({ id: `${from}-${to}`, from: { node: from, port: portFrom(from, nodes) }, to: { node: to, port: "in" }, ...rest })),
  })
  const issues = (f: unknown, context?: Parameters<typeof validateFlow>[1]) => {
    const result = validateFlow(f, context)

    return result.ok ? [] : result.issues
  }
  const reading = (prompt: string, source: unknown, context?: Parameters<typeof validateFlow>[1]) =>
    issues(flowOf([source, agent("use", prompt)], [["start", (source as { id: string }).id], [(source as { id: string }).id, "use"]]), context)

  it("reports a field the source's output schema doesn't declare, naming the known ones", () => {
    expect(reading("{{nodes.plan.output.sumary}}", agent("plan", "p", PLAN_OUTPUT))).toEqual([
      { path: "nodes.use.prompt", message: "nodes.plan.output has no \"sumary\"; it has: summary, files" },
    ])
    expect(reading("{{nodes.plan.output.summary}}", agent("plan", "p", PLAN_OUTPUT))).toEqual([])
  })

  it("walks into nested objects and array items", () => {
    expect(reading("{{nodes.plan.output.files.added.0.path}}", agent("plan", "p", PLAN_OUTPUT))).toEqual([])
    expect(reading("{{nodes.plan.output.files.removed}}", agent("plan", "p", PLAN_OUTPUT))).toEqual([
      { path: "nodes.use.prompt", message: "nodes.plan.output.files has no \"removed\"; it has: added" },
    ])
  })

  it("accepts any field of an open or unknown schema, and a failed node's reason and kind", () => {
    expect(reading("{{nodes.plan.output.anything}}", agent("plan", "p", { type: "object", properties: { a: {} }, additionalProperties: true }))).toEqual([])
    expect(reading("{{nodes.plan.output.anything}}", agent("plan", "p", {}))).toEqual([])
    expect(reading("{{nodes.plan.output.reason}} {{nodes.plan.output.kind}}", agent("plan", "p", PLAN_OUTPUT))).toEqual([])
    expect(reading("{{nodes.ask.output.anything}}", node("ask", { type: "human", question: "?", channels: [{ type: "ui" }], timeoutMin: 1 }))).toEqual([])
    expect(reading("{{nodes.d.output.anything}}", node("d", { type: "decision", mode: "expr", expr: "true" }))).toEqual([])
  })

  it("checks a script's output against what a command finishes with", () => {
    expect(reading("{{nodes.test.output.exitCode}}", node("test", { type: "script", cmd: ["true"] }))).toEqual([])
    expect(reading("{{nodes.test.output.exit}}", node("test", { type: "script", cmd: ["true"] }))).toEqual([
      { path: "nodes.use.prompt", message: "nodes.test.output has no \"exit\"; it has: exitCode, stdout, durationMs" },
    ])
  })

  it("checks a store node's output against its op in the output catalog, when there is one", () => {
    const outputs = { git: { ops: { pr: { type: "object", properties: { headSha: { type: "string" }, open: { type: "boolean" } } } }, triggers: {} } }
    const pr = node("pr", { type: "store", adapter: "git", op: "pr", args: {} })

    expect(reading("{{nodes.pr.output.headSHA}}", pr, { outputs })).toEqual([
      { path: "nodes.use.prompt", message: "nodes.pr.output has no \"headSHA\"; it has: headSha, open" },
    ])
    expect(reading("{{nodes.pr.output.headSHA}}", pr)).toEqual([])
  })

  it("checks {{trigger.…}} against the adapter trigger's payload", () => {
    const outputs = { git: { ops: {}, triggers: { push: { type: "object", properties: { ref: { type: "string" } } } } } }
    const f = flowOf([agent("use", "{{trigger.ref}} {{trigger.branch}}")], [["start", "use"]])
    f.nodes[0] = node("start", { type: "trigger", source: "adapter", adapter: "git", event: "push" })

    expect(issues(f, { outputs })).toEqual([{ path: "nodes.use.prompt", message: "trigger has no \"branch\"; it has: ref" }])
  })

  it("checks {{trigger.…}} against every trigger that can start the reader, reporting a field none declares", () => {
    const outputs = { git: { ops: {}, triggers: {
      ready: { type: "object", properties: { issue: { type: "string" } } },
      merged: { type: "object", properties: { sha: { type: "string" } } },
    } } }
    const twoTriggers = (second: Record<string, unknown>, prompt: string) => ({
      ...flowOf([node("other", { type: "trigger", ...second }), agent("use", prompt)], [["start", "use"], ["other", "use"]]),
      nodes: [node("start", { type: "trigger", source: "adapter", adapter: "git", event: "ready" }), node("other", { type: "trigger", ...second }), agent("use", prompt)],
    })
    const merged = { source: "adapter", adapter: "git", event: "merged" }

    expect(issues(twoTriggers(merged, "{{trigger.issue}} {{trigger.sha}}"), { outputs })).toEqual([])
    expect(issues(twoTriggers(merged, "{{trigger.nope}}"), { outputs })).toEqual([{ path: "nodes.use.prompt", message: "trigger has no \"nope\"; it has: issue, sha" }])
    expect(issues(twoTriggers({ source: "manual" }, "{{trigger.anything}}"), { outputs })).toEqual([])
  })

  it("reports a node that is downstream or on a parallel branch, but not one around a loop", () => {
    const later = flowOf([agent("a", "{{nodes.b.output}}"), agent("b", "b")], [["start", "a"], ["a", "b"]])
    const parallel = flowOf([agent("a", "{{nodes.b.output}}"), agent("b", "b")], [["start", "a"], ["start", "b"]])
    const loop = flowOf([agent("test", "{{nodes.fix.output}}"), agent("fix", "f")], [["start", "test"], ["test", "fix"], ["fix", "test", { maxTraversals: 3 }]])
    const message = "{{nodes.b.output}} reads b, which is not upstream of a, so it always renders empty"

    expect(issues(later)).toEqual([{ path: "nodes.a.prompt", message }])
    expect(issues(parallel)).toEqual([{ path: "nodes.a.prompt", message }])
    expect(issues(loop)).toEqual([])
  })

  it("checks plain paths in an edge's when and a decision's expr, leaving dynamic ones alone", () => {
    const test = node("test", { type: "script", cmd: ["true"] })
    const whenFlow = (when: string) => flowOf([test, agent("next", "n")], [["start", "test"], ["test", "next", { when }]])
    const exprFlow = (expr: string) => flowOf([test, node("d", { type: "decision", mode: "expr", expr })], [["start", "test"], ["test", "d"]])

    expect(issues(whenFlow("output.exitCode = 0"))).toEqual([])
    expect(issues(whenFlow("output.code = 0"))).toEqual([{ path: "edges.test-next.when", message: "output has no \"code\"; it has: exitCode, stdout, durationMs" }])
    expect(issues(whenFlow("nodes.test.output.code = 0"))).toEqual([{ path: "edges.test-next.when", message: "nodes.test.output has no \"code\"; it has: exitCode, stdout, durationMs" }])
    expect(issues(exprFlow("nodes.test.output.exitCode = 0"))).toEqual([])
    expect(issues(exprFlow("nodes.test.output.code = 0"))).toEqual([{ path: "nodes.d.expr", message: "nodes.test.output has no \"code\"; it has: exitCode, stdout, durationMs" }])
    expect(issues(exprFlow("$count(nodes.test.output.stdout) > 0"))).toEqual([])
    for (const dynamic of ["$lookup(nodes, \"test\").output.code", "nodes.*.output.code", "nodes[x].output.code", "nodes.test.output[code > 1].x", "$x.output.code"]) {
      expect(issues(exprFlow(dynamic))).toEqual([])
    }
  })

  it("reports a when or expr that reads a node that is not upstream", () => {
    const f = flowOf([agent("a", "a"), agent("b", "b"), node("d", { type: "decision", mode: "expr", expr: "nodes.b.output" })], [["start", "a"], ["start", "b"], ["a", "d", { when: "nodes.b.output" }]])

    expect(issues(f)).toEqual([
      { path: "nodes.d.expr", message: "nodes.b.output reads b, which is not upstream of d, so it always renders empty" },
      { path: "edges.a-d.when", message: "nodes.b.output reads b, which is not upstream of a, so it always renders empty" },
    ])
  })
})

describe("a Flow that works in its parent's workspace", () => {
  const flow = (trigger: Record<string, unknown>) => ({
    id: "child", name: "Child", version: 1, policy: { budgetUsd: 1 }, workspace: { type: "inherit" },
    nodes: [{ id: "start", type: "trigger", label: "Start", x: 0, y: 0, ...trigger }],
    edges: [],
  })
  const warnings = (f: unknown) => {
    const result = validateFlow(f)
    if (!result.ok) throw new Error(JSON.stringify(result.issues))
    return result.warnings.map(w => w.message)
  }

  it("warns when a cron or adapter trigger would start it on its own", () => {
    expect(warnings(flow({ source: "cron", cron: "0 12 * * *" }))).toEqual(["start: this Flow works in its parent's workspace, so it fails when its trigger starts it on its own"])
    expect(warnings(flow({ source: "adapter", adapter: "github", event: "issue.queue" }))).toHaveLength(1)
  })

  it("doesn't warn with only a manual trigger and no kind, so Flows not yet converted to Subflows stay valid", () => {
    expect(warnings(flow({ source: "manual" }))).toEqual([])
  })
})

describe("a subflow Node's input against its child's declared inputs", () => {
  const child = (inputs?: unknown[]) => ({
    id: "child", name: "Child", version: 1, policy: { budgetUsd: 1 },
    nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0, ...(inputs && { inputs }) }],
    edges: [],
  })
  const parent = (input?: Record<string, string>) => ({
    id: "parent", name: "Parent", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "sub", type: "subflow", label: "Sub", flow: "child", x: 0, y: 0, ...(input && { input }) },
    ],
    edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "sub", port: "in" } }],
  })
  const childFlow = (inputs?: unknown[]) => {
    const result = validateFlow(child(inputs))
    if (!result.ok) throw new Error(JSON.stringify(result.issues))
    return result.flow
  }
  const warnings = (f: unknown, flows?: Record<string, ReturnType<typeof childFlow>>) => {
    const result = validateFlow(f, { flows })
    if (!result.ok) throw new Error(JSON.stringify(result.issues))
    return result.warnings
  }
  const declared = [{ key: "number", type: "number", required: true }, { key: "dryRun", type: "boolean" }]

  it("warns on a required child input the node leaves out, and a key the child doesn't declare", () => {
    expect(warnings(parent({ numbr: "3" }), { child: childFlow(declared) })).toEqual([
      { path: "nodes.sub.input", message: "sub: child needs input number" },
      { path: "nodes.sub.input.numbr", message: "sub: child doesn't declare input numbr" },
    ])
  })

  it("doesn't warn when the node gives no input, since the child then gets this Run's trigger or the item", () => {
    expect(warnings(parent(), { child: childFlow(declared) })).toEqual([])
  })

  it("warns on a required child input left out even when it has a default, since a subflow Node fills in no defaults", () => {
    expect(warnings(parent({}), { child: childFlow([{ key: "dryRun", type: "boolean", required: true, default: "false" }]) })).toEqual([
      { path: "nodes.sub.input", message: "sub: child needs input dryRun" },
    ])
  })

  it("doesn't warn when the input fills every required key", () => {
    expect(warnings(parent({ number: "3", dryRun: "true" }), { child: childFlow(declared) })).toEqual([])
  })

  it("doesn't warn when the child declares no inputs, or isn't known", () => {
    expect(warnings(parent({ anything: "x" }), { child: childFlow() })).toEqual([])
    expect(warnings(parent({ anything: "x" }))).toEqual([])
  })
})

describe("a trigger's declared inputs", () => {
  const flow = (trigger: Record<string, unknown>) => ({
    id: "t", name: "T", version: 1, policy: { budgetUsd: 1 },
    nodes: [{ id: "start", type: "trigger", label: "Start", x: 0, y: 0, ...trigger }],
    edges: [],
  })
  const issues = (f: unknown) => {
    const result = validateFlow(f)
    return result.ok ? [] : result.issues
  }

  it("refuses inputs on a trigger that isn't manual, and a key declared twice", () => {
    expect(issues(flow({ source: "cron", cron: "0 12 * * *", inputs: [{ key: "a" }] }))).toEqual([
      { path: "nodes.start.inputs", message: "only a manual trigger declares inputs" },
    ])
    expect(issues(flow({ source: "manual", inputs: [{ key: "a" }, { key: "a" }] }))).toEqual([
      { path: "nodes.start.inputs.1.key", message: "input a is declared twice" },
    ])
  })

  it("refuses a default that doesn't fit its input's type", () => {
    const inputs = [
      { key: "count", type: "number", default: "abc" },
      { key: "dryRun", type: "boolean", default: "yes" },
      { key: "issue", type: "object", default: "[1]" },
      { key: "ok", type: "number", default: "3" },
      { key: "empty", type: "number", default: "" },
      { key: "text", default: "abc" },
    ]
    expect(issues(flow({ source: "manual", inputs }))).toEqual([
      { path: "nodes.start.inputs.0.default", message: "input count's default doesn't fit: takes a number" },
      { path: "nodes.start.inputs.1.default", message: "input dryRun's default doesn't fit: takes true or false" },
      { path: "nodes.start.inputs.2.default", message: "input issue's default doesn't fit: takes a JSON object" },
    ])
  })
})

describe("a Subflow", () => {
  const trigger = (more: Record<string, unknown> = {}) => ({ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0, inputs: [{ key: "sha", type: "string", required: true }], ...more })
  const subflow = (more: Record<string, unknown> = {}, nodes: unknown[] = [trigger()]) => ({
    id: "review", name: "Review", version: 1, kind: "subflow", policy: { budgetUsd: 1 }, workspace: { type: "inherit" },
    nodes, edges: [], outputs: [{ key: "approved", type: "boolean", value: "{{nodes.start.output.sha}}" }], ...more,
  })
  const issues = (f: unknown, flows?: Record<string, Flow>) => {
    const result = validateFlow(f, { flows })
    return result.ok ? [] : result.issues
  }
  const parsed = (f: unknown) => Flow.parse(ended(f))

  it("is valid with one manual trigger, inputs, outputs and its parent's workspace", () => {
    const result = validateFlow(subflow())
    expect(result.ok && result.warnings).toEqual([])
  })

  it("needs exactly one trigger, a manual one", () => {
    expect(issues(subflow({}, [trigger({ source: "cron", cron: "0 12 * * *", inputs: undefined })]))).toContainEqual({ path: "nodes.start", message: "start: a Subflow is started only by a manual trigger" })
    expect(issues(subflow({}, [trigger(), trigger({ id: "again" })]))).toContainEqual({ path: "nodes.again", message: "again: a Subflow has exactly one trigger" })
  })

  it("has no human Node", () => {
    expect(issues(subflow({}, [trigger(), { id: "ask", type: "human", label: "Ask", channels: [{ type: "ui" }], question: "?", timeoutMin: 1, x: 0, y: 0 }])))
      .toContainEqual({ path: "nodes.ask", message: "ask: a Subflow can't wait on a person" })
  })

  it("names only Nodes that exist in its outputs, and declares each key once", () => {
    const outputs = [{ key: "a", type: "string", value: "{{nodes.gone.output}}" }, { key: "a", type: "string", value: "x" }]
    expect(issues(subflow({ outputs }))).toEqual(expect.arrayContaining([
      { path: "outputs.0.value", message: "output a: unknown reference {{nodes.gone.output}}" },
      { path: "outputs.1.key", message: "output a is declared twice" },
    ]))
  })

  it("is the only Flow that may have outputs or set kind: flow with inherit", () => {
    expect(issues({ ...subflow(), kind: undefined, workspace: undefined })).toContainEqual({ path: "outputs", message: "only a Subflow (kind: subflow) has outputs" })
    expect(issues({ ...subflow(), kind: "flow", outputs: undefined })).toContainEqual({ path: "workspace", message: "only a Subflow (kind: subflow) can work in its parent's workspace" })
  })

  describe("run by a subflow Node", () => {
    const parent = (input: Record<string, string> | undefined, flow = "review") => ({
      id: "parent", name: "Parent", version: 1, policy: { budgetUsd: 1 },
      nodes: [trigger({ inputs: undefined }), { id: "sub", type: "subflow", label: "Sub", flow, x: 0, y: 0, ...(input && { input }) }],
      edges: [{ id: "a", from: { node: "start", port: "out" }, to: { node: "sub", port: "in" } }],
    })

    it("must give every required input and only declared keys", () => {
      expect(issues(parent({ shaa: "1" }), { review: parsed(subflow()) })).toEqual([
        { path: "nodes.sub.input", message: "sub: review needs input sha" },
        { path: "nodes.sub.input.shaa", message: "sub: review doesn't declare input shaa" },
      ])
      expect(issues(parent({ sha: "1" }), { review: parsed(subflow()) })).toEqual([])
      // Without input it would get the parent's trigger, which needn't hold what the Subflow requires.
      expect(issues(parent(undefined), { review: parsed(subflow()) })).toEqual([{ path: "nodes.sub.input", message: "sub: review needs input sha" }])
    })

    it("leaves a Node with each and no input to the run, which checks each item", () => {
      const f = parent(undefined)
      const each = { ...f, nodes: [f.nodes[0], { ...f.nodes[1], each: "trigger.shas" }] }
      expect(issues(each, { review: parsed(subflow()) })).toEqual([])
    })

    it("gives only declared keys to a Subflow that declares no inputs", () => {
      const bare = parsed(subflow({ outputs: undefined }, [trigger({ inputs: undefined })]))
      expect(issues(parent({ foo: "x" }), { review: bare })).toEqual([{ path: "nodes.sub.input.foo", message: "sub: review doesn't declare input foo" }])
      expect(issues(parent(undefined), { review: bare })).toEqual([])
    })

    it("can't run a Flow that says it is kind: flow", () => {
      expect(issues(parent({ sha: "1" }), { review: parsed({ ...subflow(), kind: "flow", workspace: undefined, outputs: undefined }) }))
        .toContainEqual({ path: "nodes.sub.flow", message: "sub: review is a Flow, not a Subflow" })
    })
  })
})

describe("loopsOf", () => {
  const edge = (from: string, to: string) => ({ id: `${from}-${to}`, from: { node: from, port: "out" }, to: { node: to, port: "in" } })
  const loops = (ids: string[], edges: [string, string][]) => loopsOf({ nodes: ids.map(id => ({ id })), edges: edges.map(([a, b]) => edge(a, b)) } as unknown as Flow)

  it("gives each loop's Nodes, a Node that loops to itself included, and none outside one", () => {
    expect(loops(["start", "build", "review", "poll", "end"], [["start", "build"], ["build", "review"], ["review", "build"], ["review", "poll"], ["poll", "poll"], ["poll", "end"]])).toEqual([["build", "review"], ["poll"]])
  })

  it("gives one loop where two share a Node, passing over the run's error edge", () => {
    expect(loops(["a", "b", "c"], [["a", "b"], ["b", "a"], ["b", "c"], ["c", "b"], ["run", "a"]])).toEqual([["a", "b", "c"]])
  })
})

describe("a store Node's undo", () => {
  const adapters = {
    github: {
      ops: {
        openPullRequest: { input: z.object({ title: z.string() }) },
        closePullRequest: { input: z.object({ number: z.coerce.number() }) },
      },
      triggers: {},
    },
  }
  const outputs = { github: { ops: { openPullRequest: { type: "object", properties: { number: { type: "number" } } }, closePullRequest: {} }, triggers: {} } }
  const flow = (pr: Record<string, unknown>, tell = "{{run.id}}") => ({
    id: "t", name: "T", version: 1, policy: { budgetUsd: 1, undoOnFailure: false },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "pr", type: "store", label: "PR", adapter: "github", op: "openPullRequest", args: { title: "x" }, x: 0, y: 0, ...pr },
      { id: "tell", type: "agent", label: "Tell", prompt: tell, output: {}, x: 0, y: 0 },
    ],
    edges: [
      { id: "a", from: { node: "start", port: "out" }, to: { node: "pr", port: "in" } },
      { id: "b", from: { node: "pr", port: "out" }, to: { node: "tell", port: "in" } },
    ],
  })
  const issues = (f: unknown) => {
    const result = validateFlow(f, { adapters, outputs })

    return result.ok ? [] : result.issues
  }

  it("accepts an undo op the adapter has, whose args read the Node's own output", () => {
    expect(issues(flow({ undo: { op: "closePullRequest", args: { number: "{{nodes.pr.output.number}}" } } }))).toEqual([])
  })

  it("reports an undo op the adapter lacks", () => {
    expect(issues(flow({ undo: { op: "closePR", args: {} } }))).toEqual([
      { path: "nodes.pr.undo.op", message: 'github has no op "closePR"; it has: openPullRequest, closePullRequest' },
    ])
  })

  it("reports an op or undo op named like an inherited property, rather than crashing", () => {
    expect(issues(flow({ undo: { op: "constructor", args: {} } }))).toEqual([
      { path: "nodes.pr.undo.op", message: 'github has no op "constructor"; it has: openPullRequest, closePullRequest' },
    ])
    expect(issues(flow({ op: "toString" }))).toEqual([
      { path: "nodes.pr.op", message: 'github has no op "toString"; it has: openPullRequest, closePullRequest' },
    ])
  })

  it("checks literal undo args against the undo op's input", () => {
    expect(issues(flow({ undo: { op: "closePullRequest", args: { numbr: "1" } } })).map(i => i.path)).toEqual(["nodes.pr.undo.args.numbr", "nodes.pr.undo.args.number"])
  })

  it("still refuses the Node reading itself in its own args", () => {
    expect(issues(flow({ args: { title: "{{nodes.pr.output.number}}" } }))).toEqual([
      { path: "nodes.pr.args.title", message: "{{nodes.pr.output.number}} reads pr, which is not upstream of pr, so it always renders empty" },
    ])
  })

  it("checks an undo arg's path against the Node's own output", () => {
    expect(issues(flow({ undo: { op: "closePullRequest", args: { number: "{{nodes.pr.output.num}}" } } }))).toEqual([
      { path: "nodes.pr.undo.args.number", message: "nodes.pr.output has no \"num\"; it has: number" },
    ])
  })

  it("knows {{run.undone}}", () => {
    expect(issues(flow({}, "{{run.undone}} {{run.failure.reason}}"))).toEqual([])
  })
})

describe("notes", () => {
  const note = (id: string, more: Record<string, unknown> = {}) => ({ id, x: 0, y: 0, width: 240, height: 160, text: "Why this is here.", ...more })
  const withNotes = (notes: unknown[]) => ({
    id: "n", name: "N", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "build", type: "agent", label: "Build", prompt: "go", output: {}, x: 0, y: 0 },
    ],
    edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }],
    notes,
  })
  const paths = (input: unknown) => {
    const result = validateFlow(input)

    return result.ok ? [] : result.issues.map(i => i.path)
  }

  it("accepts a Flow with notes and keeps them", () => {
    const result = validateFlow(withNotes([note("why", { color: "blue" }), note("limits")]))

    expect(result.ok && result.flow.notes).toEqual([note("why", { color: "blue" }), note("limits")])
  })

  it("gives an issue on two notes with the same id", () => {
    expect(paths(withNotes([note("why"), note("why")]))).toEqual(["notes.why"])
  })

  it("lets a note share its id with a Node, as they are separate lists", () => {
    expect(paths(withNotes([note("build")]))).toEqual([])
  })

  it.each([
    ["a width of 0", { width: 0 }, "notes.0.width"],
    ["a colour it doesn't know", { color: "orange" }, "notes.0.color"],
  ])("rejects a note with %s", (_, more, path) => {
    expect(paths(withNotes([note("why", more)]))).toEqual([path])
  })
})
