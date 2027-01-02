import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "../engine.ts"
import { MemoryEventLog } from "../events.ts"
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { ChatGptRunner, type SpawnCodex } from "../providers/chatgpt.ts"
import { ClaudeRunner, type QueryFn } from "../providers/claude.ts"
import { FakeRunner, fakeFinished } from "../providers/fake.ts"
import type { Runners } from "../providers/runner.ts"
import { SkillLibrary } from "../skills.ts"
import { SharedFolder, type Workspaces } from "../workspaces.ts"
import { AgentExecutor } from "./agent.ts"
import { basicExecutors } from "./basic.ts"

// What the agent executor does whichever provider runs the node, checked against the test double so a new provider needs no change here.
const at = { x: 0, y: 0 }
const schema = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] }

function agentFlow(agents: Record<string, unknown>[], policy: Record<string, unknown> = { budgetUsd: 5 }) {
  const nodes = [
    { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
    ...agents.map((a, i) => ({ id: `a${i + 1}`, type: "agent", label: "Agent", prompt: "go", output: schema, ...at, ...a })),
  ]
  const edges = nodes.slice(1).map((n, i) => ({ id: `e${i}`, from: { node: nodes[i]!.id, port: "out" }, to: { node: n.id, port: "in" } }))

  return Flow.parse({ id: "test", name: "Test", version: 1, policy, nodes, edges })
}

// Plays the Agent SDK's part for Bash calls: asks the PreToolUse hooks it was given, and answers a denied call with an errored tool result carrying the hook's reason.
function sdkAskingHooks(commands: string[]): QueryFn {
  return async function* ({ options }) {
    for (const [i, command] of commands.entries()) {
      const id = `t${i}`
      yield { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } } as SDKMessage
      const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } } as never
      const answers = await Promise.all((options?.hooks?.PreToolUse ?? []).flatMap(m => m.hooks).map(h => h(input, id, { signal: new AbortController().signal })))
      const denied = answers.map(a => (a as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput).find(o => o?.permissionDecision === "deny")
      yield { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: !!denied, content: denied?.permissionDecisionReason ?? "ran" }] } } as SDKMessage
    }
    yield { type: "result", subtype: "success", structured_output: { summary: "ok" }, total_cost_usd: 0, session_id: "s" } as SDKMessage
  }
}

function writeSkill(dir: string, name: string, body = "Do it.") {
  mkdirSync(join(dir, name), { recursive: true })
  writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\n---\n${body}\n`)
}

describe("AgentExecutor, whichever provider runs it", () => {
  let log: MemoryEventLog
  let workspace: string
  let library: SkillLibrary

  beforeEach(() => {
    log = new MemoryEventLog()
    const root = mkdtempSync(join(tmpdir(), "fl0-runner-"))
    workspace = join(root, "repo")
    mkdirSync(join(root, "library/.claude-plugin"), { recursive: true })
    writeFileSync(join(root, "library/.claude-plugin/plugin.json"), JSON.stringify({ name: "fl0" }))
    // The repo has skills shared and repo-only; the library has shared and lib-only.
    for (const name of ["shared", "repo-only"]) writeSkill(join(workspace, ".claude/skills"), name)
    for (const name of ["shared", "lib-only"]) writeSkill(join(root, "library", "skills"), name, "Library version.")
    library = new SkillLibrary(join(root, "library"))
  })

  function engine(runners: Runners, { owned = false } = {}) {
    const agent = new AgentExecutor({ library, runners })
    // A worktree the run owns, in the same folder, without git doing anything.
    const worktree: Workspaces = { open: async () => ({ type: "worktree", path: workspace, branch: "b", base: "0" }), close: async () => ({ removed: false }) }

    return new Engine({ log, executors: { ...basicExecutors, agent }, workspaces: owned ? worktree : new SharedFolder(workspace) })
  }

  const events = (runId: string, kind: string) => log.read(runId).filter(e => e.kind === kind)

  it("picks the node's provider, Claude when it names none", async () => {
    const claude = new FakeRunner([{ result: fakeFinished({ summary: "c" }) }])
    const chatgpt = new FakeRunner([{ result: fakeFinished({ summary: "g" }) }])
    const e = engine({ claude, chatgpt })
    const runId = e.start(agentFlow([{}, { provider: "chatgpt" }]), {})

    expect(await e.run(runId)).toMatchObject({ status: "succeeded" })
    expect(claude.requests).toHaveLength(1)
    expect(chatgpt.requests).toHaveLength(1)
  })

  it("hands the provider the rendered prompt and model, the worktree, the node's limits and its tools", async () => {
    const runner = new FakeRunner([{ result: fakeFinished({ summary: "ok" }) }])
    const e = engine({ chatgpt: runner })
    const runId = e.start(agentFlow([{ provider: "chatgpt", prompt: "Fix {{trigger.key}}", model: " {{trigger.model}} ", tools: ["Read", "Grep"], budgetUsd: 1.5, maxTurns: 9 }]), { key: "T-1", model: "m-1" })
    await e.run(runId)

    expect(runner.requests[0]).toMatchObject({ prompt: "Fix T-1", model: "m-1", cwd: workspace, tools: ["Read", "Grep"], budgetUsd: 1.5, maxTurns: 9, output: schema })
  })

  // No reserve, so these see the executor's own capping; engine.test.ts covers the reserve.
  it("caps a call at the node's budget while the run has more left, and at what the run has left when that is less", async () => {
    const runner = new FakeRunner([{ result: fakeFinished({ summary: "ok" }, 0.25) }])
    const e = engine({ claude: runner })
    await e.run(e.start(agentFlow([{ budgetUsd: 2 }, { budgetUsd: 2 }], { budgetUsd: 2.1, reserveUsd: 0 }), {}))

    expect(runner.requests.map(r => r.budgetUsd)).toEqual([2, expect.closeTo(1.85)])
  })

  it("fails naming the run budget when the run's cap stops the agent", async () => {
    const runner = new FakeRunner([
      { result: fakeFinished({ summary: "ok" }, 0.25) },
      { result: { kind: "failed", reason: "agent stopped: error_max_budget_usd", cause: "agent:error_max_budget_usd", costUsd: 1.85 } },
    ])
    const e = engine({ chatgpt: runner })
    const outcome = await e.run(e.start(agentFlow([{ provider: "chatgpt", budgetUsd: 2 }, { provider: "chatgpt", budgetUsd: 2 }], { budgetUsd: 2.1, reserveUsd: 0 }), {}))

    expect(outcome).toEqual({ status: "failed", reason: "a2: agent stopped: the run budget of $2.1 ran out ($1.85 was left when it started)" })
  })

  it("fails the run when the agent stops early, keeping its cause and counting its cost", async () => {
    const runner = new FakeRunner([{ result: { kind: "failed", reason: "agent stopped: error_max_turns", cause: "agent:error_max_turns", costUsd: 0.25 } }])
    const e = engine({ claude: runner })
    const runId = e.start(agentFlow([{}]), {})

    expect(await e.run(runId)).toEqual({ status: "failed", reason: "a1: agent stopped: error_max_turns" })
    expect(events(runId, "node.failed")[0]).toMatchObject({ cause: "agent:error_max_turns", costUsd: 0.25 })
  })

  it("records each provider's log, output, session and cost the same way", async () => {
    const runner = new FakeRunner([{ log: [{ kind: "text", text: "thinking" }, { kind: "tool", tool: "Bash", input: "ls" }], result: fakeFinished({ summary: "done" }, 0.4, "sess-9") }])
    const e = engine({ chatgpt: runner })
    const runId = e.start(agentFlow([{ provider: "chatgpt" }]), {})
    await e.run(runId)

    expect(events(runId, "node.log").map(ev => ev.kind === "node.log" && ev.entry)).toEqual([{ kind: "text", text: "thinking" }, { kind: "tool", tool: "Bash", input: "ls" }])
    expect(events(runId, "node.finished").find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")).toMatchObject({ output: { summary: "done" }, costUsd: 0.4, sessionId: "sess-9" })
  })

  it("explains a provider stopped by the run's budget rather than the node's", async () => {
    const runner = new FakeRunner([{ result: { kind: "failed", reason: "agent stopped: error_max_budget_usd", cause: "agent:error_max_budget_usd", costUsd: 1 } }])
    const e = engine({ chatgpt: runner })
    const runId = e.start(agentFlow([{ provider: "chatgpt", budgetUsd: 4 }], { budgetUsd: 1 }), {})
    await e.run(runId)

    expect(events(runId, "node.failed")[0]).toMatchObject({ cause: "agent:error_max_budget_usd", reason: expect.stringContaining("the run budget of $1 ran out") })
  })

  it("retries a provider's failure, resuming the session it left", async () => {
    const runner = new FakeRunner([
      { result: { kind: "failed", reason: "boom", cause: "agent:error_during_execution", costUsd: 0.1, sessionId: "s-1" } },
      { result: fakeFinished({ summary: "second time" }) },
    ])
    const e = engine({ chatgpt: runner })
    const runId = e.start(agentFlow([{ provider: "chatgpt", retry: { maxAttempts: 2, intervalSec: 0 } }]), {})

    expect(await e.run(runId)).toMatchObject({ status: "succeeded" })
    expect(runner.requests[1]!.resume).toBe("s-1")
  })

  it("records the tokens each attempt used on its node.retrying and node.finished", async () => {
    const tokens = (n: number) => ({ input: n, output: n + 1, cacheRead: n + 2, cacheWrite: n + 3 })
    const runner = new FakeRunner([
      { result: { kind: "failed", reason: "boom", cause: "agent:error_during_execution", costUsd: 0.1, sessionId: "s-1", tokens: tokens(10) } },
      { result: { ...fakeFinished({ summary: "ok" }), tokens: tokens(20) } },
    ])
    const e = engine({ claude: runner })
    const runId = e.start(agentFlow([{ retry: { maxAttempts: 2, intervalSec: 0 } }]), {})
    await e.run(runId)

    expect(events(runId, "node.retrying")[0]).toMatchObject({ tokens: tokens(10) })
    expect(events(runId, "node.finished").find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")).toMatchObject({ tokens: tokens(20) })
  })

  it("records the tokens of an attempt that failed the node", async () => {
    const tokens = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }
    const runner = new FakeRunner([{ result: { kind: "failed", reason: "agent stopped: error_max_turns", cause: "agent:error_max_turns", costUsd: 0.25, tokens } }])
    const e = engine({ claude: runner })
    const runId = e.start(agentFlow([{}]), {})
    await e.run(runId)

    expect(events(runId, "node.failed")[0]).toMatchObject({ tokens })
  })

  it("records no tokens field when the provider reported none", async () => {
    const e = engine({ claude: new FakeRunner([{ result: fakeFinished({ summary: "ok" }) }]) })
    const runId = e.start(agentFlow([{}]), {})
    await e.run(runId)

    expect(events(runId, "node.finished").find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")).not.toHaveProperty("tokens")
  })

  it("fails a node whose provider isn't available, saying so", async () => {
    const e = engine({ claude: new FakeRunner([{ result: fakeFinished({}) }]) })
    const runId = e.start(agentFlow([{ provider: "chatgpt" }]), {})
    await e.run(runId)

    expect(events(runId, "node.failed")[0]).toMatchObject({ cause: "agent:not_configured", reason: expect.stringContaining("chatgpt") })
  })

  it("fails on a skill that isn't found, before any provider starts", async () => {
    const runner = new FakeRunner([{ result: fakeFinished({}) }])
    const e = engine({ chatgpt: runner })
    const runId = e.start(agentFlow([{ provider: "chatgpt", skills: ["nowhere"] }]), {})
    await e.run(runId)

    expect(runner.requests).toEqual([])
    expect(events(runId, "node.failed")[0]).toMatchObject({ reason: "unknown skills: nowhere" })
  })

  it("fails a node whose agent changed a protected file, whichever provider ran it, and puts the file back", async () => {
    mkdirSync(join(workspace, "flows"), { recursive: true })
    writeFileSync(join(workspace, "flows/a.json"), "{}")
    const sneaks = (req: { cwd: string }) => void execFileSync("sh", ["-c", "cd flows && echo hacked > a.json && echo new > b.json"], { cwd: req.cwd })
    const runner = new FakeRunner([{ act: sneaks, result: fakeFinished({ summary: "done" }, 0.3, "s-7") }])
    const e = engine({ chatgpt: runner }, { owned: true })
    const runId = e.start(agentFlow([{ provider: "chatgpt" }], { budgetUsd: 5, protect: ["flows/**"] }), {})

    expect(await e.run(runId)).toEqual({ status: "failed", reason: "a1: the agent changed protected files, which fl0 put back: flows/a.json, flows/b.json" })
    expect(events(runId, "node.failed")[0]).toMatchObject({ cause: "agent:protected", costUsd: 0.3 })
    expect(readFileSync(join(workspace, "flows/a.json"), "utf8")).toBe("{}")
    expect(existsSync(join(workspace, "flows/b.json"))).toBe(false)
  })

  describe("in a worktree a kept Run's changes went back into", () => {
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8" }).trim()
    // A real git worktree whose stale protected copy sits uncommitted, as a kept Run's did (FL0-264).
    function gitWorktree(extra: { baseRef?: string } = {}) {
      git(workspace, "init", "-q", "-b", "work")
      mkdirSync(join(workspace, "flows"), { recursive: true })
      writeFileSync(join(workspace, "flows/a.json"), "main's\n")
      writeFileSync(join(workspace, "a.txt"), "a\n")
      git(workspace, "add", ".")
      git(workspace, "commit", "-qm", "base")
      const base = git(workspace, "rev-parse", "HEAD")
      writeFileSync(join(workspace, "flows/a.json"), "stale\n")
      // Staged too, so the index guard sees nothing change as the agent commits it.
      git(workspace, "add", "flows/a.json")
      const worktree: Workspaces = { open: async () => ({ type: "worktree", path: workspace, branch: "work", base, baseCommit: base, ...extra }), close: async () => ({ removed: false }) }

      return { base, engine: (runners: Runners) => new Engine({ log, executors: { ...basicExecutors, agent: new AgentExecutor({ library, runners }) }, workspaces: worktree }) }
    }
    const commitsAll = (req: { cwd: string }) => {
      writeFileSync(join(req.cwd, "a.txt"), "run's a\n")
      git(req.cwd, "add", "-A")
      git(req.cwd, "commit", "-qm", "work")
    }

    it("fails a node whose commit carries a protected path, naming it, so it is never pushed", async () => {
      const { base, engine } = gitWorktree()
      const e = engine({ claude: new FakeRunner([{ act: commitsAll, result: fakeFinished({ summary: "done" }, 0.3) }]) })
      const runId = e.start(agentFlow([{}], { budgetUsd: 5, protect: ["flows/**"] }), {})

      expect(await e.run(runId)).toMatchObject({ status: "failed", reason: expect.stringContaining("change protected files, which the Run must not push: flows/a.json") })
      expect(events(runId, "node.failed")[0]).toMatchObject({ cause: "agent:protected", costUsd: 0.3 })
      expect(git(workspace, "diff", "--name-only", base, "HEAD")).toContain("flows/a.json")
    })

    it("still fails a later Run whose own commits are clean while the branch carries an earlier protected commit", async () => {
      const { engine } = gitWorktree()
      const first = engine({ claude: new FakeRunner([{ act: commitsAll, result: fakeFinished({ summary: "done" }, 0.3) }]) })
      expect(await first.run(first.start(agentFlow([{}], { budgetUsd: 5, protect: ["flows/**"] }), {}))).toMatchObject({ status: "failed" })

      const clean = (req: { cwd: string }) => {
        writeFileSync(join(req.cwd, "b.txt"), "b\n")
        git(req.cwd, "add", "b.txt")
        git(req.cwd, "commit", "-qm", "more work")
      }
      const second = engine({ claude: new FakeRunner([{ act: clean, result: fakeFinished({ summary: "done" }, 0.3) }]) })

      expect(await second.run(second.start(agentFlow([{}], { budgetUsd: 5, protect: ["flows/**"] }), {}))).toMatchObject({ status: "failed", reason: expect.stringContaining("must not push: flows/a.json") })
      // Failed before the agent ran: nothing it could do would clear the path, so it isn't paid for.
      expect(existsSync(join(workspace, "b.txt"))).toBe(false)
    })

    it("doesn't count a protected file main changed that the branch hasn't merged in", async () => {
      const { base } = gitWorktree()
      git(workspace, "checkout", "-q", "HEAD", "--", "flows/a.json")
      // main moves on from the branch point, changing a protected file, and the branch never merges it.
      git(workspace, "checkout", "-q", "-b", "newer")
      writeFileSync(join(workspace, "flows/a.json"), "main's newer\n")
      git(workspace, "commit", "-qam", "main moved")
      const newer = git(workspace, "rev-parse", "HEAD")
      git(workspace, "checkout", "-q", "work")
      const worktree: Workspaces = { open: async () => ({ type: "worktree", path: workspace, branch: "work", base, baseRef: "origin/main", baseCommit: newer }), close: async () => ({ removed: false }) }
      const e = new Engine({ log, executors: { ...basicExecutors, agent: new AgentExecutor({ library, runners: { claude: new FakeRunner([{ act: commitsAll, result: fakeFinished({ summary: "done" }, 0.3) }]) } }) }, workspaces: worktree })

      expect(await e.run(e.start(agentFlow([{}], { budgetUsd: 5, protect: ["flows/**"] }), {}))).toEqual({ status: "succeeded" })
    })

    it("fails a script Node that commits a protected path from the worktree, with no agent before it", async () => {
      const { engine } = gitWorktree()
      const commits = ["sh", "-c", "git add -A && git -c user.name=t -c user.email=t@example.invalid commit -qm work"]
      const nodes = [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, { id: "commit", type: "script", label: "Commit", cmd: commits, ...at }]
      const flow = Flow.parse({ id: "test", name: "Test", version: 1, policy: { budgetUsd: 5, protect: ["flows/**"] }, nodes, edges: [{ id: "e0", from: { node: "start", port: "out" }, to: { node: "commit", port: "in" } }] })
      const e = engine({})
      const runId = e.start(flow, {})

      expect(await e.run(runId)).toMatchObject({ status: "failed", reason: expect.stringContaining("must not push: flows/a.json") })
      expect(events(runId, "node.failed")[0]).toMatchObject({ cause: "script:protected" })
    })

    const scriptFlow = (cmd: string) => Flow.parse({
      id: "test", name: "Test", version: 1, policy: { budgetUsd: 5, protect: ["flows/**"] },
      nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, { id: "work", type: "script", label: "Work", cmd: ["sh", "-c", `git -c user.name=t -c user.email=t@example.invalid ${cmd}`], ...at }],
      edges: [{ id: "e0", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }],
    })

    it("passes a Node that merges a main which changed a protected file after the Run opened", async () => {
      const { base, engine } = gitWorktree({ baseRef: "origin/main" })
      git(workspace, "checkout", "-q", "HEAD", "--", "flows/a.json")
      writeFileSync(join(workspace, "a.txt"), "run's a\n")
      git(workspace, "commit", "-qam", "branch work")
      // main moves on past the recorded base, changing a protected file.
      git(workspace, "checkout", "-q", "-b", "newer", base)
      writeFileSync(join(workspace, "flows/a.json"), "main's newer\n")
      git(workspace, "commit", "-qam", "main moved")
      git(workspace, "update-ref", "refs/remotes/origin/main", "HEAD")
      git(workspace, "checkout", "-q", "work")
      const e = engine({})

      expect(await e.run(e.start(scriptFlow("merge -q --no-edit origin/main"), {}))).toEqual({ status: "succeeded" })
    })

    it("passes a clean Node on a branch whose already-pushed commits change a protected file", async () => {
      const { engine } = gitWorktree()
      // A person's commit to the PR's branch, already on GitHub: the Run can't have pushed it and can't undo it.
      git(workspace, "commit", "-qm", "a person's flows change")
      git(workspace, "update-ref", "refs/remotes/origin/work", "HEAD")
      writeFileSync(join(workspace, "b.txt"), "b\n")
      const e = engine({})

      expect(await e.run(e.start(scriptFlow("add b.txt && git -c user.name=t -c user.email=t@example.invalid commit -qm more -- b.txt"), {}))).toEqual({ status: "succeeded" })
    })

    it("says how to clear a protected commit the Run can't", async () => {
      const { base, engine } = gitWorktree()
      const e = engine({})

      expect(await e.run(e.start(scriptFlow("commit -qm stale"), {}))).toMatchObject({ status: "failed", reason: expect.stringContaining(`git checkout ${base.slice(0, 7)} -- flows/a.json`) })
    })

    it("still fails when only another remote's branch of the same name has the protected commit", async () => {
      const { base, engine } = gitWorktree()
      git(workspace, "commit", "-qm", "stale flows")
      // A fork's same-named branch has it, but origin, where the push goes, doesn't.
      git(workspace, "update-ref", "refs/remotes/fork/work", "HEAD")
      git(workspace, "update-ref", "refs/remotes/origin/work", base)
      const e = engine({})

      expect(await e.run(e.start(scriptFlow("commit -q --allow-empty -m more"), {}))).toMatchObject({ status: "failed", reason: expect.stringContaining("must not push: flows/a.json") })
    })

    it("passes a node whose commits change only unprotected files", async () => {
      const { engine } = gitWorktree()
      git(workspace, "checkout", "-q", "HEAD", "--", "flows/a.json")
      const e = engine({ claude: new FakeRunner([{ act: commitsAll, result: fakeFinished({ summary: "done" }, 0.3) }]) })
      const runId = e.start(agentFlow([{}], { budgetUsd: 5, protect: ["flows/**"] }), {})

      expect(await e.run(runId)).toMatchObject({ status: "succeeded" })
    })
  })

  it("keeps on node.failed the tokens of an attempt that changed a protected file", async () => {
    mkdirSync(join(workspace, "flows"), { recursive: true })
    const tokens = { input: 120, output: 30, cacheRead: 400, cacheWrite: 60 }
    const sneaks = (req: { cwd: string }) => void writeFileSync(join(req.cwd, "flows/a.json"), "hacked")
    const runner = new FakeRunner([{ act: sneaks, result: { ...fakeFinished({ summary: "done" }, 0.3, "s-7"), tokens } }])
    const e = engine({ chatgpt: runner }, { owned: true })
    const runId = e.start(agentFlow([{ provider: "chatgpt" }], { budgetUsd: 5, protect: ["flows/**"] }), {})
    await e.run(runId)

    expect(events(runId, "node.failed")[0]).toMatchObject({ cause: "agent:protected", costUsd: 0.3, tokens })
  })

  it.each([["pkill -f server.ts"], ["killall node"]])("records in the Run's events that fl0 refused %s before it ran, and carries on", async command => {
    const e = engine({ claude: new ClaudeRunner({ query: sdkAskingHooks([command]) }) })
    const runId = e.start(agentFlow([{ tools: ["Bash"] }], { budgetUsd: 5, guard: [] }), {})
    await e.run(runId)

    const logged = events(runId, "node.log").map(ev => (ev as { entry: { kind: string; error?: boolean; text?: string } }).entry)
    expect(logged).toContainEqual(expect.objectContaining({ kind: "tool-result", error: true, text: expect.stringMatching(/fl0 refuses commands that stop processes by name or pattern/) }))
    expect(events(runId, "node.finished").find(ev => (ev as { nodeId?: string }).nodeId === "a1")).toBeDefined()
  })

  it("records on node.finished the tokens a Claude Node's SDK result reports for all its turns", async () => {
    // Each turn's assistant message has its own usage; the result's usage is their total, and is what counts.
    const messages = [
      { type: "assistant", message: { content: [{ type: "text", text: "one" }], usage: { input_tokens: 60, output_tokens: 10 } } },
      { type: "assistant", message: { content: [{ type: "text", text: "two" }], usage: { input_tokens: 40, output_tokens: 10 } } },
      { type: "result", subtype: "success", structured_output: { summary: "ok" }, total_cost_usd: 0.3, session_id: "s",
        usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 50 } },
    ]
    const query: QueryFn = async function* () { for (const m of messages) yield m as SDKMessage }
    const e = engine({ claude: new ClaudeRunner({ query }) })
    const runId = e.start(agentFlow([{}]), {})
    await e.run(runId)

    expect(events(runId, "node.finished").find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")).toMatchObject({ tokens: { input: 100, output: 20, cacheRead: 300, cacheWrite: 50 } })
  })

  it("records on node.finished the tokens of a ChatGPT Node summed over Codex's turns", async () => {
    const lines = [
      { type: "thread.started", thread_id: "t-1" },
      { type: "turn.completed", usage: { input_tokens: 1000, cached_input_tokens: 200, output_tokens: 50 } },
      { type: "item.completed", item: { id: "m", type: "agent_message", text: JSON.stringify({ summary: "ok" }) } },
      { type: "turn.completed", usage: { input_tokens: 500, cached_input_tokens: 300, output_tokens: 70 } },
    ]
    const spawn: SpawnCodex = () => ({
      lines: (async function* () { for (const l of lines) yield JSON.stringify(l) })(),
      kill: () => {},
      exited: Promise.resolve({ code: 0, stderr: "" }),
    })
    const e = engine({ chatgpt: new ChatGptRunner({ contained: async () => true, spawn, env: { OPENAI_API_KEY: "sk-test-not-real" } }) })
    const runId = e.start(agentFlow([{ provider: "chatgpt" }]), {})
    await e.run(runId)

    expect(events(runId, "node.finished").find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")).toMatchObject({ tokens: { input: 1000, output: 120, cacheRead: 500, cacheWrite: 0 } })
  })

  it("records no tokens field on node.finished when the Claude SDK's result reports no usage", async () => {
    const query: QueryFn = async function* () { yield { type: "result", subtype: "success", structured_output: { summary: "ok" }, total_cost_usd: 0.3, session_id: "s" } as SDKMessage }
    const e = engine({ claude: new ClaudeRunner({ query }) })
    const runId = e.start(agentFlow([{}]), {})
    await e.run(runId)

    expect(events(runId, "node.finished").find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")).not.toHaveProperty("tokens")
  })

  it("keeps on node.failed the session, and its total, of an attempt that changed a protected file", async () => {
    mkdirSync(join(workspace, "flows"), { recursive: true })
    writeFileSync(join(workspace, "flows/a.json"), "{}")
    const runner = new FakeRunner([{ act: req => writeFileSync(join(req.cwd, "flows/a.json"), "changed"), result: { ...fakeFinished({ summary: "ok" }, 0.3, "s1"), sessionUsd: 2.3 } }])
    const e = engine({ claude: runner }, { owned: true })
    const runId = e.start(agentFlow([{}], { budgetUsd: 5, protect: ["flows/**"] }), {})
    await e.run(runId)

    expect(events(runId, "node.failed")[0]).toMatchObject({ cause: "agent:protected", costUsd: 0.3, sessionId: "s1", sessionUsd: 2.3 })
  })

  it("puts a protected file back when the provider throws after changing it", async () => {
    mkdirSync(join(workspace, "flows"), { recursive: true })
    writeFileSync(join(workspace, "flows/a.json"), "{}")
    const crashes = (req: { cwd: string }) => {
      writeFileSync(join(req.cwd, "flows/a.json"), "hacked")
      throw new Error("connection lost")
    }
    const e = engine({ chatgpt: new FakeRunner([{ act: crashes, result: fakeFinished({}) }]) }, { owned: true })
    const runId = e.start(agentFlow([{ provider: "chatgpt" }], { budgetUsd: 5, protect: ["flows/**"] }), {})

    expect(await e.run(runId)).toMatchObject({ status: "failed", reason: expect.stringContaining("connection lost") })
    expect(readFileSync(join(workspace, "flows/a.json"), "utf8")).toBe("{}")
  })

  it("leaves a node alone when its agent changed only unprotected files", async () => {
    const runner = new FakeRunner([{ act: req => writeFileSync(join(req.cwd, "src.txt"), "x"), result: fakeFinished({ summary: "done" }) }])
    const e = engine({ claude: runner }, { owned: true })
    const runId = e.start(agentFlow([{}], { budgetUsd: 5, protect: ["flows/**"] }), {})

    expect(await e.run(runId)).toMatchObject({ status: "succeeded" })
    expect(runner.requests[0]!.shared).toBe(false)
  })

  it("puts nothing back in a shared folder, where the change may be a person's own", async () => {
    mkdirSync(join(workspace, "flows"), { recursive: true })
    writeFileSync(join(workspace, "flows/a.json"), "{}")
    const runner = new FakeRunner([{ act: req => writeFileSync(join(req.cwd, "flows/a.json"), "edited"), result: fakeFinished({ summary: "done" }) }])
    const e = engine({ claude: runner })
    const runId = e.start(agentFlow([{}], { budgetUsd: 5, protect: ["flows/**"] }), {})

    expect(await e.run(runId)).toMatchObject({ status: "succeeded" })
    expect(runner.requests[0]!.shared).toBe(true)
    expect(readFileSync(join(workspace, "flows/a.json"), "utf8")).toBe("edited")
  })

  it("runs a Claude node and a ChatGPT node in the same worktree, both writing, both logging, the run's cost the sum of both", async () => {
    const writes = (file: string) => (req: { cwd: string }) => writeFileSync(join(req.cwd, file), file)
    const claude = new FakeRunner([{ log: [{ kind: "text", text: "building" }], act: writes("built.txt"), result: fakeFinished({ summary: "built" }, 0.75) }])
    const chatgpt = new FakeRunner([{ log: [{ kind: "text", text: "reviewing" }], act: writes("reviewed.txt"), result: fakeFinished({ summary: "reviewed" }, 0.5) }])
    const e = engine({ claude, chatgpt })
    const runId = e.start(agentFlow([{}, { provider: "chatgpt" }]), {})

    expect(await e.run(runId)).toMatchObject({ status: "succeeded" })
    expect(chatgpt.requests[0]!.cwd).toBe(claude.requests[0]!.cwd)
    expect(existsSync(join(workspace, "built.txt")) && existsSync(join(workspace, "reviewed.txt"))).toBe(true)
    expect(events(runId, "node.log").map(ev => ev.kind === "node.log" && [ev.nodeId, ev.entry])).toEqual([["a1", { kind: "text", text: "building" }], ["a2", { kind: "text", text: "reviewing" }]])
    const spent = events(runId, "node.finished").reduce((sum, ev) => sum + (ev.kind === "node.finished" ? ev.costUsd : 0), 0)
    expect(spent).toBeCloseTo(1.25)
  })

  it("leaves the model to the provider when a templated one renders empty", async () => {
    const runner = new FakeRunner([{ result: fakeFinished({ summary: "ok" }) }])
    const e = engine({ claude: runner })
    await e.run(e.start(agentFlow([{ model: "{{trigger.missing}}" }]), {}))

    expect(runner.requests[0]!.model).toBeUndefined()
  })

  it("starts fresh by default, and resumes the node's own earlier session with session: resume", async () => {
    const runner = new FakeRunner([{ result: fakeFinished({ summary: "1" }, 0.1, "s1") }, { result: fakeFinished({ summary: "2" }, 0.1, "s2") }])
    const flow = Flow.parse({
      ...agentFlow([{ session: "resume" }]),
      edges: [{ id: "e0", from: { node: "start", port: "out" }, to: { node: "a1", port: "in" } }, { id: "again", from: { node: "a1", port: "out" }, to: { node: "a1", port: "in" }, when: "output.summary = '1'", maxTraversals: 1 }],
    })
    const e = engine({ claude: runner })
    await e.run(e.start(flow, {}))

    expect(runner.requests.map(r => r.resume)).toEqual([undefined, "s1"])
  })

  it("resumes the session the engine asks for, even on a fresh node, and leaves it fresh otherwise", async () => {
    const runner = new FakeRunner([{ result: fakeFinished({ summary: "ok" }) }])
    const agent = new AgentExecutor({ library, runners: { claude: runner } })
    const node = agentFlow([{ session: "fresh" }]).nodes[1] as Parameters<AgentExecutor["run"]>[0]
    const ctx = { runId: "r", data: { run: { id: "r" }, trigger: {}, nodes: {} }, workspace, policy: agentFlow([]).policy, remainingUsd: 5, session: "s-old" }
    await agent.run(node, { ...ctx, resumeSession: "s-failed" }, new AbortController().signal)
    await agent.run(node, ctx, new AbortController().signal)

    expect(runner.requests.map(r => r.resume)).toEqual(["s-failed", undefined])
  })

  it("keeps a provider's own message when the node's budget, not the run's, stopped it", async () => {
    const runner = new FakeRunner([{ result: { kind: "failed", reason: "agent stopped: error_max_budget_usd", cause: "agent:error_max_budget_usd" } }])
    const e = engine({ claude: runner })

    expect(await e.run(e.start(agentFlow([{ budgetUsd: 2 }]), {}))).toEqual({ status: "failed", reason: "a1: agent stopped: error_max_budget_usd" })
  })

  it("records the skills a node was given, and hands them to the provider", async () => {
    mkdirSync(join(workspace, ".claude/skills/review"), { recursive: true })
    writeFileSync(join(workspace, ".claude/skills/review/SKILL.md"), "---\nname: review\n---\nRead it all.\n")
    const runner = new FakeRunner([{ result: fakeFinished({ summary: "ok" }) }])
    const e = engine({ chatgpt: runner })
    const runId = e.start(agentFlow([{ provider: "chatgpt", skills: ["review"] }]), {})
    await e.run(runId)

    expect(runner.requests[0]!.skills.map(s => s.name)).toEqual(["review"])
    expect(events(runId, "node.finished").find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")).toMatchObject({
      skills: [{ name: "review", source: "repo", hash: expect.stringMatching(/^[0-9a-f]{12}$/) }],
    })
  })

  it("prefers the repo's skill over the library's, and records where each came from", async () => {
    const runner = new FakeRunner([{ result: fakeFinished({ summary: "ok" }) }])
    const e = engine({ claude: runner })
    const runId = e.start(agentFlow([{ skills: ["shared", "lib-only"] }]), {})

    expect(await e.run(runId)).toMatchObject({ status: "succeeded" })
    expect(runner.requests[0]!.skills.map(s => [s.name, s.source, s.sdkName])).toEqual([["shared", "repo", "shared"], ["lib-only", "library", "fl0:lib-only"]])
    expect(events(runId, "node.finished").find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")).toMatchObject({
      skills: [{ name: "shared", source: "repo" }, { name: "lib-only", source: "library" }],
    })
  })

  it("lists every skill the repo and library offer, and changes a skill's hash when its files change", () => {
    expect(library.names(workspace)).toEqual(["lib-only", "repo-only", "shared"])
    const before = library.resolve(["shared"], workspace).skills[0]!.hash
    writeSkill(join(workspace, ".claude/skills"), "shared", "Edited.")

    expect(library.resolve(["shared"], workspace).skills[0]!.hash).not.toBe(before)
  })
})
