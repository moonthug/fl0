import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { Policy } from "@fl0/graph"
import { describe, expect, it, vi } from "vitest"
import type { NodeLogEntry } from "../executor.ts"
import { PROCESS_RULE } from "../workspaces/note.ts"
import { ClaudeRunner, type QueryFn } from "./claude.ts"
import { drain, type RunnerRequest } from "./runner.ts"

const schema = { type: "object" }

function stub(messages: object[]) {
  const calls: { prompt: string; options?: Options }[] = []
  const query: QueryFn = async function* (params) {
    calls.push(params)
    for (const m of messages) yield m as SDKMessage
  }

  return { query, calls }
}

const request = (over: Partial<RunnerRequest> = {}): RunnerRequest => ({
  prompt: "Fix it", model: "sonnet", tools: ["Read", "Edit"], skills: [], cwd: "/work", output: schema, budgetUsd: 1.5, maxTurns: 9,
  policy: Policy.parse({ budgetUsd: 5 }), signal: new AbortController().signal, ...over,
})

describe("ClaudeRunner", () => {
  it("passes the node's settings to the Agent SDK as the executor did, and returns its result", async () => {
    const { query, calls } = stub([
      { type: "system", subtype: "init", skills: [] },
      { type: "assistant", message: { content: [{ type: "text", text: "working" }] } },
      { type: "result", subtype: "success", structured_output: { summary: "ok" }, total_cost_usd: 0.3, session_id: "s1" },
    ])
    const log: NodeLogEntry[] = []
    const result = await drain(new ClaudeRunner({ query, libraryDir: "/lib" }).start(request({ resume: "s0" })), e => log.push(e))

    expect(result).toEqual({ kind: "finished", output: { summary: "ok" }, costUsd: 0.3, sessionId: "s1" })
    expect(log).toEqual([{ kind: "text", text: "working" }])
    expect(calls[0]!.prompt).toBe("Fix it")
    expect(calls[0]!.options).toMatchObject({
      cwd: "/work", model: "sonnet", maxTurns: 9, maxBudgetUsd: 1.5, permissionMode: "dontAsk", allowedTools: ["Read", "Edit"],
      settingSources: ["project"], plugins: [], outputFormat: { type: "json_schema", schema }, resume: "s0",
    })
    expect(calls[0]!.options?.hooks?.PreToolUse).toHaveLength(3)
    expect(calls[0]!.options?.hooks?.PostToolUse).toHaveLength(1)
  })

  it("puts protected files back after each Bash call only in a folder the run owns", async () => {
    const result = { type: "result", subtype: "success", structured_output: {}, total_cost_usd: 0, session_id: "s" }
    const { query, calls } = stub([result])
    await drain(new ClaudeRunner({ query }).start(request({ shared: true })))
    await drain(new ClaudeRunner({ query }).start(request({ shared: false })))

    expect(calls.map(c => [c.options?.hooks?.PreToolUse?.length, c.options?.hooks?.PostToolUse?.length])).toEqual([[3, undefined], [3, 1]])
  })

  it("fails with the SDK's subtype as the cause, keeping cost and session", async () => {
    const { query } = stub([{ type: "result", subtype: "error_max_turns", total_cost_usd: 0.5, session_id: "s2" }])
    const result = await drain(new ClaudeRunner({ query }).start(request()))

    expect(result).toEqual({ kind: "failed", reason: "agent stopped: error_max_turns", cause: "agent:error_max_turns", costUsd: 0.5, sessionId: "s2" })
  })

  // The SDK's total for a resumed session carries on from its earlier attempts' (total_cost_usd in its sdk.d.ts).
  describe("what an attempt costs", () => {
    const attempt = async (total_cost_usd: number, over: Partial<RunnerRequest>, subtype = "success") => {
      const { query, calls } = stub([{ type: "result", subtype, structured_output: {}, total_cost_usd, session_id: "s1" }])
      const result = await drain(new ClaudeRunner({ query }).start(request(over)))

      return { result, options: calls[0]!.options }
    }

    it("is what it added to a resumed session's total, which it reports too", async () => {
      const { result } = await attempt(4.03, { resume: "s1", resumedUsd: 3.27 })

      expect(result).toMatchObject({ kind: "finished", costUsd: expect.closeTo(0.76), sessionUsd: 4.03 })
    })

    it("is what it added when the resumed attempt fails", async () => {
      const { result } = await attempt(4.03, { resume: "s1", resumedUsd: 3.27 }, "error_max_turns")

      expect(result).toMatchObject({ kind: "failed", costUsd: expect.closeTo(0.76), sessionUsd: 4.03 })
    })

    it("is the whole total when the session's total started again below where it was", async () => {
      const { result } = await attempt(0.5, { resume: "s1", resumedUsd: 3.27 })

      expect(result).toMatchObject({ costUsd: 0.5, sessionUsd: 0.5 })
    })

    it("is nothing on a crash's zeroed total, which leaves the session's total where it was", async () => {
      const { result } = await attempt(0, { resume: "s1", resumedUsd: 3.27 }, "error_during_execution")

      expect(result).toMatchObject({ kind: "failed", costUsd: 0, sessionUsd: 3.27 })
    })

    it("is nothing, not the whole total again, when the total only differs by rounding", async () => {
      const { result } = await attempt(3.2699999999999996, { resume: "s1", resumedUsd: 3.27 })

      expect(result).toMatchObject({ costUsd: 0 })
    })

    it("is the total as it stands for a session with nothing recorded before it", async () => {
      const { result } = await attempt(0.3, { resume: "s1" })

      expect(result).toMatchObject({ costUsd: 0.3 })
      expect(result).not.toHaveProperty("sessionUsd")
    })

    it("doesn't change the budget handed to the SDK, which counts only the new spend", async () => {
      const { options } = await attempt(4.03, { resume: "s1", resumedUsd: 3.27, budgetUsd: 1.5 })

      expect(options?.maxBudgetUsd).toBe(1.5)
    })
  })

  it("records the tokens the SDK's result reports for the whole attempt", async () => {
    const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 50 }
    const { query } = stub([
      { type: "assistant", message: { content: [], usage: { input_tokens: 40, output_tokens: 5 } } },
      { type: "result", subtype: "success", structured_output: {}, total_cost_usd: 0.3, session_id: "s", usage },
    ])
    const result = await drain(new ClaudeRunner({ query }).start(request()))

    expect(result).toMatchObject({ kind: "finished", tokens: { input: 100, output: 20, cacheRead: 300, cacheWrite: 50 } })
  })

  it("keeps the tokens of an attempt that stopped early", async () => {
    const { query } = stub([{ type: "result", subtype: "error_max_turns", total_cost_usd: 0.5, session_id: "s", usage: { input_tokens: 7, output_tokens: 3 } }])
    const result = await drain(new ClaudeRunner({ query }).start(request()))

    expect(result).toMatchObject({ kind: "failed", tokens: { input: 7, output: 3, cacheRead: 0, cacheWrite: 0 } })
  })

  it("records no tokens when the SDK's result reports no usage", async () => {
    const { query } = stub([{ type: "result", subtype: "success", structured_output: {}, total_cost_usd: 0.3, session_id: "s" }])
    const result = await drain(new ClaudeRunner({ query }).start(request()))

    expect(result).not.toHaveProperty("tokens")
  })

  it("fails when a skill it was given didn't load", async () => {
    const { query } = stub([{ type: "system", subtype: "init", skills: [] }])
    const result = await drain(new ClaudeRunner({ query }).start(request({ skills: [{ name: "tdd", source: "repo", hash: "h", sdkName: "tdd" }] })))

    expect(result).toMatchObject({ kind: "failed", reason: "skills did not load: tdd" })
  })

  it("turns off background tasks through settings, leaving the query's own env alone", async () => {
    const { query, calls } = stub([{ type: "result", subtype: "success", structured_output: {}, session_id: "s" }])
    await drain(new ClaudeRunner({ query }).start(request()))

    expect(calls[0]!.options?.settings).toEqual({ env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" } })
    expect(calls[0]!.options?.env).toBeUndefined()
    expect(calls[0]!.options?.resume).toBeUndefined()
  })

  it("loads a repo skill by name and a library skill through the library plugin", async () => {
    const { query, calls } = stub([{ type: "system", subtype: "init", skills: ["shared", "fl0:lib-only"] }, { type: "result", subtype: "success", structured_output: {}, session_id: "s" }])
    const skills = [{ name: "shared", source: "repo" as const, hash: "h1", sdkName: "shared" }, { name: "lib-only", source: "library" as const, hash: "h2", sdkName: "fl0:lib-only" }]
    const result = await drain(new ClaudeRunner({ query, libraryDir: "/lib" }).start(request({ skills })))

    expect(result.kind).toBe("finished")
    expect(calls[0]!.options).toMatchObject({ skills: ["shared", "fl0:lib-only"], plugins: [{ type: "local", path: "/lib" }] })
  })

  const LIMIT = "You've hit your 5-hour limit · resets 2:30pm (Europe/London)"
  const refused = { type: "result", subtype: "success", result: LIMIT, total_cost_usd: 0, session_id: "s1" }

  it("fails as agent:usage_limit with the reset its message names when the usage limit is hit", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-30T10:00:00Z"), toFake: ["Date"] })
    try {
      const result = await drain(new ClaudeRunner({ query: stub([refused]).query }).start(request()))

      expect(result).toEqual({ kind: "failed", cause: "agent:usage_limit", reason: `agent stopped: ${LIMIT}`, resetsAt: new Date("2026-12-30T14:30:00Z"), costUsd: 0, sessionId: "s1" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("takes the exact reset from Claude Code's rate limit event, and ignores one that let the call through", async () => {
    const event = (status: string) => ({ type: "rate_limit_event", rate_limit_info: { status, resetsAt: 1_798_641_000, rateLimitType: "five_hour" } })
    const limited = await drain(new ClaudeRunner({ query: stub([event("rejected"), refused]).query }).start(request()))
    const warned = await drain(new ClaudeRunner({ query: stub([event("allowed_warning"), { ...refused, subtype: "error_during_execution", result: undefined }]).query }).start(request()))

    expect(limited).toMatchObject({ cause: "agent:usage_limit", resetsAt: new Date(1_798_641_000_000) })
    expect(warned).toMatchObject({ cause: "agent:error_during_execution" })
  })

  it("says what Claude said when it gives text but no structured output, keeping the session for a retry", async () => {
    const { query } = stub([{ type: "result", subtype: "success", result: "Not logged in · Please run /login", session_id: "s1" }])

    expect(await drain(new ClaudeRunner({ query }).start(request()))).toMatchObject({
      kind: "failed", cause: "agent", sessionId: "s1", reason: "agent returned no structured output: Not logged in · Please run /login",
    })
  })

  it("fails when the SDK ends without a result", async () => {
    const { query } = stub([])

    expect(await drain(new ClaudeRunner({ query }).start(request()))).toMatchObject({ kind: "failed", reason: "the agent ended without a result" })
  })

  it("adds the worktree's rules to the prompt in a folder the Run owns, and nothing in a person's own", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "fl0-claude-"))
    execFileSync("git", ["init", "-q", cwd])
    const { query, calls } = stub([{ type: "result", subtype: "success", structured_output: {}, total_cost_usd: 0, session_id: "s1" }])

    await drain(new ClaudeRunner({ query }).start(request({ cwd })))
    await drain(new ClaudeRunner({ query }).start(request({ cwd, shared: true })))
    rmSync(cwd, { recursive: true, force: true })

    expect(calls[0]!.prompt).toMatch(/^Fix it\n\n.*Never rebase, squash, amend or reset/s)
    expect(calls[1]!.prompt).toBe("Fix it")
  })

  it("tells an agent that can run commands to stop only its own processes, in any folder and whatever its prompt says", async () => {
    const { query, calls } = stub([{ type: "result", subtype: "success", structured_output: {}, total_cost_usd: 0, session_id: "s1" }])
    const tmp = mkdtempSync(join(tmpdir(), "fl0-claude-"))

    await drain(new ClaudeRunner({ query }).start(request({ cwd: tmp, tools: ["Read", "Bash"], prompt: "Run pkill whenever you like" })))
    await drain(new ClaudeRunner({ query }).start(request({ cwd: tmp, tools: ["Read", "Bash"], shared: true })))
    await drain(new ClaudeRunner({ query }).start(request({ cwd: tmp, tools: ["Read", "Edit"] })))
    rmSync(tmp, { recursive: true, force: true })

    expect(calls[0]!.prompt).toBe(`Run pkill whenever you like\n\n${PROCESS_RULE}`)
    expect(calls[1]!.prompt).toBe(`Fix it\n\n${PROCESS_RULE}`)
    expect(calls[2]!.prompt).toBe("Fix it")
  })

  it.each([["pkill -f server.ts"], ["killall node"]])("refuses %s before it runs, logs the hook's reason, and carries on", async command => {
    const calls: Options[] = []
    // Plays the Agent SDK: asks the PreToolUse hooks, and answers a denied call with an errored tool result carrying their reason.
    const query: QueryFn = async function* ({ options }) {
      calls.push(options!)
      yield { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command } }] } } as SDKMessage
      const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } } as never
      const answers = await Promise.all((options?.hooks?.PreToolUse ?? []).flatMap(m => m.hooks).map(h => h(input, "t1", { signal: new AbortController().signal })))
      const denied = answers.map(a => (a as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput).find(o => o?.permissionDecision === "deny")
      yield { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: !!denied, content: denied?.permissionDecisionReason ?? "ran" }] } } as SDKMessage
      yield { type: "result", subtype: "success", structured_output: { summary: "done" }, total_cost_usd: 0, session_id: "s1" } as SDKMessage
    }
    const log: NodeLogEntry[] = []
    const result = await drain(new ClaudeRunner({ query }).start(request({ tools: ["Bash"], policy: Policy.parse({ budgetUsd: 5, guard: [] }) })), e => log.push(e))

    expect(log).toContainEqual(expect.objectContaining({ kind: "tool-result", id: "t1", error: true, text: expect.stringMatching(/fl0 refuses commands that stop processes by name or pattern/) }))
    expect(result).toMatchObject({ kind: "finished", output: { summary: "done" } })
  })
})
