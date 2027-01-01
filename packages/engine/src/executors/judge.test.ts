import { tmpdir } from "node:os"
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type { FlowEdge } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import type { NodeLogEntry, RunContext } from "../executor.ts"
import type { QueryFn } from "../providers/claude.ts"
import { JUDGE_MODEL, JudgeExecutor } from "./judge.ts"

type Call = { prompt: string; options?: Options }

// Plays back one result message and records what the call was given.
function stubQuery(result: Record<string, unknown>, before: unknown[] = []): { query: QueryFn; calls: Call[] } {
  const calls: Call[] = []
  const query: QueryFn = async function* (params) {
    calls.push(params)
    for (const message of before) yield message as SDKMessage
    yield { type: "result", session_id: "s1", total_cost_usd: 0.01, ...result } as SDKMessage
  }

  return { query, calls }
}

const picked = (choice: string, reasoning = "because") => ({ subtype: "success", structured_output: { choice, reasoning } })
const edge = (port: string, extra: Partial<FlowEdge> = {}): FlowEdge => ({ id: `j-${port}`, from: { node: "judge", port: port }, to: { node: `${port}-end`, port: "in" }, ...extra })
const judge = (extra: Record<string, unknown> = {}) =>
  ({ id: "judge", type: "decision" as const, label: "Judge", mode: "judge" as const, rubric: "Is {{trigger.title}} small?", join: "any" as const, x: 0, y: 0, ...extra })

function context(extra: Partial<RunContext> = {}): RunContext {
  return {
    runId: "r1",
    data: { run: { id: "r1" }, trigger: { title: "FL0-41" }, nodes: { plan: { output: { files: 3 } } } },
    workspace: tmpdir(),
    policy: { budgetUsd: 5, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] },
    remainingUsd: 4,
    edges: [edge("yes"), edge("no")],
    ...extra,
  }
}

const signal = () => new AbortController().signal

describe("JudgeExecutor", () => {
  it("asks with the rendered rubric, what the run has so far and each choice", async () => {
    const { query, calls } = stubQuery(picked("yes"))
    await new JudgeExecutor({ query }).run(judge(), context({ edges: [edge("yes", { label: "build it" }), edge("no")] }), signal())

    expect(calls[0]!.prompt).toContain("Is FL0-41 small?")
    expect(calls[0]!.prompt).toContain('"files": 3')
    expect(calls[0]!.prompt).toContain("- yes: build it")
    expect(calls[0]!.prompt).toContain("- no")
  })

  it("limits the choice to the Ports that have an Edge out", async () => {
    const choices = async (edges: FlowEdge[]) => {
      const { query, calls } = stubQuery(picked("yes"))
      await new JudgeExecutor({ query }).run(judge(), context({ edges }), signal())
      const format = calls[0]!.options!.outputFormat as unknown as { schema: { properties: { choice: { enum: string[] } }; required: string[] } }
      expect(format.schema.required).toEqual(["choice", "reasoning"])

      return format.schema.properties.choice.enum
    }

    expect(await choices([edge("yes"), edge("no")])).toEqual(["yes", "no"])
    expect(await choices([edge("yes"), { ...edge("yes"), id: "j-yes-2" }])).toEqual(["yes"])
  })

  it("uses the small model with no tools, and keeps under what the run has left", async () => {
    const { query, calls } = stubQuery(picked("yes"))
    await new JudgeExecutor({ query }).run(judge(), context({ remainingUsd: 0.4 }), signal())

    expect(calls[0]!.options).toMatchObject({ model: JUDGE_MODEL, allowedTools: [], permissionMode: "dontAsk", settingSources: [], maxBudgetUsd: 0.4, cwd: tmpdir() })
    expect(JUDGE_MODEL).toBe("claude-haiku-5-5")
  })

  it("offers no more than minNodeUsd", async () => {
    const { query, calls } = stubQuery(picked("yes"))
    await new JudgeExecutor({ query }).run(judge(), context(), signal())

    expect(calls[0]!.options!.maxBudgetUsd).toBe(1)
  })

  it("finishes with the choice, its reasoning and what it cost", async () => {
    const { query } = stubQuery(picked("no", "it touches nine files"))

    expect(await new JudgeExecutor({ query }).run(judge(), context(), signal())).toEqual({ kind: "finished", output: { choice: "no", reasoning: "it touches nine files" }, costUsd: 0.01 })
  })

  it("logs what the model said", async () => {
    const entries: NodeLogEntry[] = []
    const { query } = stubQuery(picked("yes"), [{ type: "assistant", message: { content: [{ type: "text", text: "Looks small." }] } }])
    await new JudgeExecutor({ query }).run(judge(), context({ log: e => entries.push(e) }), signal())

    expect(entries).toEqual([{ kind: "text", text: "Looks small." }])
  })

  it.each([
    ["no rubric", judge({ rubric: undefined }), context()],
    ["a blank rubric", judge({ rubric: "  " }), context()],
    ["no Edge out", judge(), context({ edges: [] })],
  ])("fails as a decision, without asking, with %s", async (_, node, ctx) => {
    const { query, calls } = stubQuery(picked("yes"))

    expect(await new JudgeExecutor({ query }).run(node, ctx, signal())).toMatchObject({ kind: "failed", cause: "decision" })
    expect(calls).toEqual([])
  })

  it("fails as a decision when the choice isn't one it was given, and still counts the cost", async () => {
    const { query } = stubQuery(picked("no"))
    const result = await new JudgeExecutor({ query }).run(judge(), context({ edges: [edge("yes")] }), signal())

    expect(result).toMatchObject({ kind: "failed", cause: "decision", costUsd: 0.01 })
  })

  it("fails as a decision when there is no structured output", async () => {
    const { query } = stubQuery({ subtype: "success", result: "Not logged in" })
    const result = await new JudgeExecutor({ query }).run(judge(), context(), signal())

    expect(result).toMatchObject({ kind: "failed", cause: "decision", costUsd: 0.01, reason: expect.stringContaining("Not logged in") })
  })

  it("fails with the SDK's subtype as its cause when the model stops early", async () => {
    const { query } = stubQuery({ subtype: "error_max_turns" })
    const result = await new JudgeExecutor({ query }).run(judge(), context(), signal())

    expect(result).toMatchObject({ kind: "failed", cause: "agent:error_max_turns", costUsd: 0.01 })
  })

  it("still evaluates an expr decision, without asking a model", async () => {
    const { query, calls } = stubQuery(picked("yes"))
    const node = judge({ mode: "expr", expr: "nodes.plan.output.files < 5", rubric: undefined })

    expect(await new JudgeExecutor({ query }).run(node, context(), signal())).toEqual({ kind: "finished", output: true })
    expect(calls).toEqual([])
  })
})
