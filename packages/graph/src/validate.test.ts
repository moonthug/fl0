import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { Id } from "./schema.ts"
import { renderOptions } from "./templates.ts"
import { ended } from "./testing.ts"
import { issueTarget, validateFlow as validateAsIs } from "./validate.ts"

const bugToPr = JSON.parse(readFileSync(new URL("../../../flows/bug-to-pr.json", import.meta.url), "utf8"))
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

describe("decisions", () => {
  const withDecision = (decision: Record<string, unknown>) => ({
    id: "d", name: "D", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "pick", type: "decision", label: "Pick", x: 0, y: 0, ...decision },
    ],
    edges: [{ id: "s-p", from: "start", to: "pick" }],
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

  it("accepts a cron trigger with a catch-up window, but not one of zero minutes", () => {
    const f = clone()
    f.nodes.push({ id: "daily", type: "trigger", label: "Daily", source: "cron", cron: "0 12 * * *", catchupMin: 120, x: 0, y: 0 })
    f.edges.push({ id: "daily-fix", from: "daily", to: "fix" })
    expect(validateFlow(f)).toMatchObject({ ok: true, flow: { nodes: expect.arrayContaining([expect.objectContaining({ id: "daily", catchupMin: 120 })]) } })

    f.nodes.at(-1)!.catchupMin = 0
    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: `nodes.${f.nodes.length - 1}.catchupMin` }] })
  })

  it("accepts a trigger's overlap, but only a known one", () => {
    const f = clone()
    f.nodes.push({ id: "daily", type: "trigger", label: "Daily", source: "cron", cron: "0 12 * * *", overlap: "queueLatest", x: 0, y: 0 })
    f.edges.push({ id: "daily-fix", from: "daily", to: "fix" })
    expect(validateFlow(f)).toMatchObject({ ok: true, flow: { nodes: expect.arrayContaining([expect.objectContaining({ id: "daily", overlap: "queueLatest" })]) } })

    f.nodes.at(-1)!.overlap = "bogus"
    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: `nodes.${f.nodes.length - 1}.overlap` }] })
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

    it("accepts the run's error edge", () => {
      const f = clone()
      f.edges.push({ id: "run-failed", from: "run", to: "gates", port: "error" })

      expect(issuesOf(f)).toEqual([])
    })

    it("rejects an error edge from a trigger", () => {
      const f = clone()
      f.edges.push({ id: "start-failed", from: triggerId(f), to: "fix", port: "error" })

      expect(issuesOf(f)).toEqual([{ path: "edges.start-failed.port", message: 'no port "error": trigger has ports out' }])
    })

    it("rejects a second error edge from the run", () => {
      const f = clone()
      f.edges.push({ id: "run-a", from: "run", to: "fix", on: "failure" }, { id: "run-b", from: "run", to: "gates", on: "failure" })

      expect(issuesOf(f)).toEqual([{ path: "edges.run-b.from", message: 'a flow can have only one error edge from "run"' }])
    })

    describe("timeout edges", () => {
      const withHuman = () => {
        const f = clone()
        f.nodes.push({ id: "nudge", type: "human", label: "Ask", channels: [{ type: "ui" }], question: "Ship it?", timeoutMin: 30, x: 0, y: 0 })
        f.edges.push({ id: "fix-ask", from: "fix", to: "nudge" })

        return f
      }

      it("accepts a timeout edge from a human node", () => {
        const f = withHuman()
        f.edges.push({ id: "nudge-late", from: "nudge", to: "gates", on: "timeout" })

        expect(issuesOf(f)).toEqual([])
      })

      it.each([
        ["an agent", "fix", 'no port "timeout": agent has ports out'],
        ["a trigger", "trigger", 'no port "timeout": trigger has ports out'],
        ["the run", "run", '"run" takes only error'],
      ])("rejects a timeout edge from %s", (_name, from, message) => {
        const f = withHuman()
        const source = from === "trigger" ? triggerId(f) : from
        f.edges.push({ id: "late", from: source, to: "gates", on: "timeout" })

        expect(issuesOf(f)).toContainEqual({ path: "edges.late.port", message })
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
      f.edges.push({ id: "run-tell", from: "run", to: "tell", port: "error" })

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

  it("rejects an agent's model that reads a node that does not exist", () => {
    const f = clone()
    f.nodes.find((n: { id: string }) => n.id === "fix").model = "{{nodes.ghost.output.stdout}}"

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "nodes.fix.model", message: "unknown reference {{nodes.ghost.output.stdout}}" }] })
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

describe("retried store nodes", () => {
  const op = (effect?: string) => ({ input: z.object({}), ...(effect && { effect }) })
  const adapters = { chat: { ops: { post: op("write"), say: op("keyed"), read: op("read"), set: op("idempotent"), old: op() }, triggers: {} } }
  const flow = (opName: string, retry?: unknown) => ({
    id: "t", name: "T", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "send", type: "store", label: "Send", adapter: "chat", op: opName, ...(retry !== undefined && { retry }), x: 0, y: 0 },
    ],
    edges: [{ id: "a", from: "start", to: "send" }],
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
    edges: [{ id: "s-a", from: "start", to: "ask" }],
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
    edges: [{ id: "s-a", from: "start", to: "ask" }],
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
    edges: [{ id: "s-d", from: "start", to: "done" }, ...edges],
  })

  it("defaults its outcome to succeeded, with no reason", () => {
    const result = validateFlow(withEnd({}))

    expect(result.ok && result.flow.nodes[1]).toEqual({ id: "done", type: "end", label: "Done", x: 0, y: 0, join: "any", outcome: "succeeded" })
  })

  it("refuses an edge out of it", () => {
    const result = validateFlow(withEnd({}, [{ id: "d-a", from: "done", to: "after" }]))

    expect(result.ok ? [] : result.issues).toContainEqual({ path: "edges.d-a.from", message: "an End has no way out" })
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
    edges: [{ id: "s-w", from: "start", to: "work" }, ...edges],
  })

  it("is refused on a node other than an End with no edges out", () => {
    expect(validateAsIs(flow([]))).toEqual({ ok: false, issues: [{ path: "nodes.work", message: "work has nowhere to go; add an End" }] })
  })

  it("is not refused on an End", () => {
    expect(validateAsIs(flow([{ id: "w-d", from: "work", to: "done" }]))).toMatchObject({ ok: true, warnings: [] })
  })
})

describe("subflow input references", () => {
  const withSub = (sub: Record<string, unknown>) => ended({
    id: "t", name: "T", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
      { id: "sub", type: "subflow", label: "Sub", flow: "run-checks", x: 0, y: 0, ...sub },
    ],
    edges: [{ id: "a", from: "start", to: "sub" }],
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
})
