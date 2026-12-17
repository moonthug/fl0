import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "../engine.ts"
import { MemoryEventLog } from "../events.ts"
import { AgentExecutor, type QueryFn } from "./agent.ts"
import { SkillLibrary } from "../skills.ts"
import { basicExecutors } from "./basic.ts"
import { SharedFolder } from "../workspaces.ts"

const at = { x: 0, y: 0 }
const schema = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] }

type Call = { prompt: string; options?: Options }

// Plays back one result message per call and records what each call was given.
// The init message reports the skills asked for, unless `loads` says otherwise.
function stubQuery(results: Record<string, unknown>[], loads?: string[]): { query: QueryFn; calls: Call[] } {
  const calls: Call[] = []
  const query: QueryFn = async function* (params) {
    calls.push(params)
    yield { type: "system", subtype: "init", skills: loads ?? params.options?.skills ?? [] } as SDKMessage
    yield { type: "result", session_id: `s${calls.length}`, total_cost_usd: 0.25, ...results[calls.length - 1] } as SDKMessage
  }

  return { query, calls }
}

function writeSkill(dir: string, name: string, body = "Do it.") {
  mkdirSync(join(dir, name), { recursive: true })
  writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\n---\n${body}\n`)
}

// A worked repo with skills `shared` and `repo-only`, and a library with `shared` and `lib-only`.
function skillsFixture() {
  const root = mkdtempSync(join(tmpdir(), "fl0-skills-"))
  const workspace = join(root, "repo")
  const libraryDir = join(root, "library")

  mkdirSync(join(libraryDir, ".claude-plugin"), { recursive: true })
  writeFileSync(join(libraryDir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "fl0" }))
  for (const name of ["shared", "repo-only"]) writeSkill(join(workspace, ".claude/skills"), name)
  for (const name of ["shared", "lib-only"]) writeSkill(join(libraryDir, "skills"), name, "Library version.")

  return { workspace, library: new SkillLibrary(libraryDir) }
}

const success = (output: unknown) => ({ subtype: "success", structured_output: output })

function agentFlow(...agents: Record<string, unknown>[]) {
  const nodes = [
    { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
    ...agents.map((a, i) => ({ id: `a${i + 1}`, type: "agent", label: "Agent", output: schema, ...at, ...a })),
  ]
  const edges = nodes.slice(1).map((n, i) => ({ id: `e${i}`, from: nodes[i]!.id, to: n.id }))

  return Flow.parse({ id: "test", name: "Test", version: 1, policy: { budgetUsd: 5 }, nodes, edges })
}

describe("AgentExecutor", () => {
  let log: MemoryEventLog
  let fixture: ReturnType<typeof skillsFixture>

  beforeEach(() => {
    log = new MemoryEventLog()
    fixture = skillsFixture()
  })

  function engine(query: QueryFn) {
    const agent = new AgentExecutor({ library: fixture.library, query })

    return new Engine({ log, executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(fixture.workspace) })
  }

  it("renders the prompt, passes the node's limits and records output and cost", async () => {
    const { query, calls } = stubQuery([success({ summary: "fixed" })])
    const flow = agentFlow({ prompt: "Fix {{trigger.key}}", skills: ["repo-only"], model: "sonnet", maxTurns: 9, budgetUsd: 1.5 })
    const e = engine(query)
    const runId = e.start(flow, { key: "FL0-1" })

    expect(await e.run(runId)).toEqual({ status: "succeeded", reason: undefined })
    expect(calls[0]!.prompt).toBe("Fix FL0-1")
    expect(calls[0]!.options).toMatchObject({
      cwd: fixture.workspace,
      model: "sonnet",
      maxTurns: 9,
      maxBudgetUsd: 1.5,
      permissionMode: "dontAsk",
      skills: ["repo-only"],
      plugins: [],
      outputFormat: { type: "json_schema", schema },
    })
    expect(calls[0]!.options?.hooks?.PreToolUse).toHaveLength(1)
    expect(log.read(runId).find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")).toMatchObject({
      output: { summary: "fixed" },
      costUsd: 0.25,
      sessionId: "s1",
    })
  })

  it("renders a templated model, and leaves the default model when it renders empty", async () => {
    const { query, calls } = stubQuery([success({ summary: "1" }), success({ summary: "2" })])
    const flow = agentFlow({ prompt: "go", model: " {{trigger.model}}\n" }, { prompt: "go", model: "{{trigger.missing}}" })
    const e = engine(query)
    const runId = e.start(flow, { model: "claude-haiku-5-5" })

    expect(await e.run(runId)).toEqual({ status: "succeeded", reason: undefined })
    expect(calls[0]!.options?.model).toBe("claude-haiku-5-5")
    expect(calls[1]!.options?.model).toBeUndefined()
  })

  it("resumes the node's own earlier session when it runs again", async () => {
    const { query, calls } = stubQuery([success({ summary: "1" }), success({ summary: "2" })])
    const flow = Flow.parse({
      ...agentFlow({ prompt: "go", session: "resume" }),
      edges: [
        { id: "e0", from: "start", to: "a1" },
        { id: "again", from: "a1", to: "a1", when: "output.summary = '1'", maxTraversals: 1 },
      ],
    })
    const e = engine(query)

    await e.run(e.start(flow, {}))

    expect(calls[0]!.options?.resume).toBeUndefined()
    expect(calls[1]!.options?.resume).toBe("s1")
  })

  it("turns off background tasks, so nothing an agent leaves running can answer its session's next resume", async () => {
    const { query, calls } = stubQuery([success({ summary: "done" })])
    const e = engine(query)

    await e.run(e.start(Flow.parse(agentFlow({ prompt: "go" })), {}))

    expect(calls[0]!.options?.settings).toEqual({ env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" } })
    expect(calls[0]!.options?.env).toBeUndefined()
  })

  it("starts fresh sessions by default", async () => {
    const { query, calls } = stubQuery([success({ summary: "1" }), success({ summary: "2" })])
    const e = engine(query)

    await e.run(e.start(agentFlow({ prompt: "one" }, { prompt: "two" }), {}))

    expect(calls.map(c => c.options?.resume)).toEqual([undefined, undefined])
  })

  it("fails the run when the agent stops early, and still counts its cost", async () => {
    const { query } = stubQuery([{ subtype: "error_max_turns" }])
    const e = engine(query)
    const runId = e.start(agentFlow({ prompt: "go" }), {})

    expect(await e.run(runId)).toEqual({ status: "failed", reason: "a1: agent stopped: error_max_turns" })
    expect(log.read(runId).find(ev => ev.kind === "node.failed")).toMatchObject({ costUsd: 0.25 })
  })

  it("fails when the agent gives no structured output", async () => {
    const { query } = stubQuery([{ subtype: "success" }])
    const e = engine(query)

    expect(await e.run(e.start(agentFlow({ prompt: "go" }), {}))).toMatchObject({ status: "failed" })
  })

  it("says what the agent said when it gives text but no structured output", async () => {
    const { query } = stubQuery([{ subtype: "success", result: "Not logged in · Please run /login" }])
    const e = engine(query)
    const runId = e.start(agentFlow({ prompt: "go" }), {})
    await e.run(runId)

    expect(log.read(runId).find(ev => ev.kind === "node.failed")).toMatchObject({
      reason: "agent returned no structured output: Not logged in · Please run /login",
    })
  })

  describe("run budget", () => {
    const withBudget = (budgetUsd: number, ...agents: Record<string, unknown>[]) => {
      const f = agentFlow(...agents)
      f.policy.budgetUsd = budgetUsd
      // No reserve, so these see the executor's own capping; engine.test.ts covers the reserve.
      f.policy.reserveUsd = 0

      return f
    }

    it("caps a call at the node's budget while the run has more left", async () => {
      const { query, calls } = stubQuery([success({ summary: "ok" })])
      const e = engine(query)
      await e.run(e.start(withBudget(5, { prompt: "go", budgetUsd: 2 }), {}))

      expect(calls[0]!.options?.maxBudgetUsd).toBe(2)
    })

    it("caps a call at what is left of the run budget when that is less", async () => {
      const { query, calls } = stubQuery([success({ summary: "ok" }), success({ summary: "ok" })])
      const e = engine(query)
      await e.run(e.start(withBudget(2.1, { prompt: "one", budgetUsd: 2 }, { prompt: "two", budgetUsd: 2 }), {}))

      expect(calls[0]!.options?.maxBudgetUsd).toBe(2)
      expect(calls[1]!.options?.maxBudgetUsd).toBeCloseTo(1.85)
    })

    it("fails naming the run budget when the run's cap stops the agent", async () => {
      const { query } = stubQuery([success({ summary: "ok" }), { subtype: "error_max_budget_usd", total_cost_usd: 1.85 }])
      const e = engine(query)
      const outcome = await e.run(e.start(withBudget(2.1, { prompt: "one", budgetUsd: 2 }, { prompt: "two", budgetUsd: 2 }), {}))

      expect(outcome).toEqual({ status: "failed", reason: "a2: agent stopped: the run budget of $2.1 ran out ($1.85 was left when it started)" })
    })

    it("keeps the node's own message when the node's cap stops the agent", async () => {
      const { query } = stubQuery([{ subtype: "error_max_budget_usd" }])
      const e = engine(query)

      expect(await e.run(e.start(withBudget(5, { prompt: "go", budgetUsd: 2 }), {}))).toEqual({ status: "failed", reason: "a1: agent stopped: error_max_budget_usd" })
    })
  })

  describe("failure cause", () => {
    // The executor on its own; engine.test.ts covers the engine passing the cause on as a failure edge's output.kind.
    async function failWith(results: Record<string, unknown>[], node: Record<string, unknown> = {}, remainingUsd = 5, extra: Record<string, string> = {}) {
      const { query, calls } = stubQuery(results)
      lastCalls = calls
      const agent = new AgentExecutor({ library: fixture.library, query })
      const flow = agentFlow({ prompt: "go", budgetUsd: 2, ...node })
      const ctx = { runId: "r", data: { run: { id: "r" }, trigger: {}, nodes: {} }, workspace: fixture.workspace, policy: flow.policy, remainingUsd, ...extra }

      return agent.run(flow.nodes[1] as Parameters<AgentExecutor["run"]>[0], ctx, new AbortController().signal)
    }
    let lastCalls: Call[] = []

    it("hands back the session a failed attempt left, so a retry can resume it", async () => {
      expect(await failWith([{ subtype: "error_during_execution" }])).toMatchObject({ kind: "failed", sessionId: "s1" })
      expect(await failWith([{ subtype: "success" }])).toMatchObject({ kind: "failed", sessionId: "s1" })
    })

    it("resumes the session the engine asks for, even on a fresh node", async () => {
      await failWith([{ subtype: "error_max_turns" }], { session: "fresh" }, 5, { resumeSession: "s-failed", session: "s-old" })

      expect(lastCalls[0]!.options?.resume).toBe("s-failed")
    })

    it("reports what the agent does as it goes, through the run's log", async () => {
      const entries: unknown[] = []
      const query: QueryFn = async function* (params) {
        yield { type: "system", subtype: "init", skills: params.options?.skills ?? [] } as SDKMessage
        yield { type: "assistant", message: { content: [{ type: "text", text: "On it." }] } } as SDKMessage
        yield { type: "result", subtype: "success", session_id: "s1", total_cost_usd: 0.1, structured_output: {} } as SDKMessage
      }
      const agent = new AgentExecutor({ library: fixture.library, query })
      const flow = agentFlow({ prompt: "go", budgetUsd: 2 })
      const ctx = { runId: "r", data: { run: { id: "r" }, trigger: {}, nodes: {} }, workspace: fixture.workspace, policy: flow.policy, remainingUsd: 5, log: (e: unknown) => entries.push(e) }

      await agent.run(flow.nodes[1] as Parameters<AgentExecutor["run"]>[0], ctx, new AbortController().signal)

      expect(entries).toEqual([{ kind: "text", text: "On it." }])
    })

    it("leaves a fresh node fresh when nothing asks for a resume", async () => {
      await failWith([{ subtype: "error_max_turns" }], { session: "fresh" }, 5, { session: "s-old" })

      expect(lastCalls[0]!.options?.resume).toBeUndefined()
    })

    it("names the SDK's stop reason", async () => {
      expect(await failWith([{ subtype: "error_max_turns" }])).toMatchObject({ kind: "failed", cause: "agent:error_max_turns" })
      expect(await failWith([{ subtype: "error_during_execution" }])).toMatchObject({ cause: "agent:error_during_execution" })
    })

    it("keeps the stop reason when the run budget stops the agent", async () => {
      expect(await failWith([{ subtype: "error_max_budget_usd" }], {}, 1)).toMatchObject({
        cause: "agent:error_max_budget_usd",
        reason: expect.stringContaining("run budget"),
      })
    })

    it("says plain agent for a failure the SDK gives no reason for", async () => {
      expect(await failWith([{ subtype: "success" }])).toMatchObject({ cause: "agent", reason: expect.stringContaining("no structured output") })
      expect(await failWith([], { skills: ["ghost"] })).toMatchObject({ cause: "agent", reason: "unknown skills: ghost" })
    })
  })

  describe("skills", () => {
    it("prefers the repo's skill and loads library skills through the library plugin", async () => {
      const { query, calls } = stubQuery([success({ summary: "ok" })])
      const e = engine(query)
      const runId = e.start(agentFlow({ prompt: "go", skills: ["shared", "lib-only"] }), {})

      expect(await e.run(runId)).toMatchObject({ status: "succeeded" })
      expect(calls[0]!.options?.skills).toEqual(["shared", "fl0:lib-only"])
      expect(calls[0]!.options?.plugins).toEqual([{ type: "local", path: fixture.library.dir }])

      const finished = log.read(runId).find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")
      expect(finished).toMatchObject({
        skills: [
          { name: "shared", source: "repo", hash: expect.stringMatching(/^[0-9a-f]{12}$/) },
          { name: "lib-only", source: "library", hash: expect.stringMatching(/^[0-9a-f]{12}$/) },
        ],
      })
    })

    it("fails the node without starting an agent when a skill is unknown", async () => {
      const { query, calls } = stubQuery([success({ summary: "ok" })])
      const e = engine(query)

      expect(await e.run(e.start(agentFlow({ prompt: "go", skills: ["nope"] }), {}))).toEqual({
        status: "failed",
        reason: "a1: unknown skills: nope",
      })
      expect(calls).toHaveLength(0)
    })

    it("fails when the agent's session didn't load a pinned skill", async () => {
      const { query } = stubQuery([success({ summary: "ok" })], ["repo-only"])
      const e = engine(query)

      expect(await e.run(e.start(agentFlow({ prompt: "go", skills: ["repo-only", "lib-only"] }), {}))).toEqual({
        status: "failed",
        reason: "a1: skills did not load: lib-only",
      })
    })

    it("lists every skill the repo and library offer", () => {
      expect(fixture.library.names(fixture.workspace)).toEqual(["lib-only", "repo-only", "shared"])
    })

    it("changes a skill's hash when its files change", () => {
      const before = fixture.library.resolve(["shared"], fixture.workspace).skills[0]!.hash
      writeSkill(join(fixture.workspace, ".claude/skills"), "shared", "Edited.")

      expect(fixture.library.resolve(["shared"], fixture.workspace).skills[0]!.hash).not.toBe(before)
    })
  })
})
