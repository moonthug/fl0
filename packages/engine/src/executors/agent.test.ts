import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "../engine.ts"
import { MemoryEventLog } from "../events.ts"
import { AgentExecutor, type QueryFn } from "./agent.ts"
import { basicExecutors } from "./basic.ts"

const at = { x: 0, y: 0 }
const schema = { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] }

type Call = { prompt: string; options?: Options }

// Plays back one result message per call and records what each call was given.
function stubQuery(results: Record<string, unknown>[]): { query: QueryFn; calls: Call[] } {
  const calls: Call[] = []
  const query: QueryFn = async function* (params) {
    calls.push(params)
    yield { type: "result", session_id: `s${calls.length}`, total_cost_usd: 0.25, ...results[calls.length - 1] } as SDKMessage
  }

  return { query, calls }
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

  beforeEach(() => {
    log = new MemoryEventLog()
  })

  function engine(query: QueryFn) {
    return new Engine({ log, executors: { ...basicExecutors, agent: new AgentExecutor(query) }, workspace: "/work" })
  }

  it("renders the prompt, passes the node's limits and records output and cost", async () => {
    const { query, calls } = stubQuery([success({ summary: "fixed" })])
    const flow = agentFlow({ prompt: "Fix {{trigger.key}}", skills: ["tdd"], model: "sonnet", maxTurns: 9, budgetUsd: 1.5 })
    const e = engine(query)
    const runId = e.start(flow, { key: "FL0-1" })

    expect(await e.run(runId)).toEqual({ status: "succeeded", reason: undefined })
    expect(calls[0]!.prompt).toBe("Fix FL0-1")
    expect(calls[0]!.options).toMatchObject({
      cwd: "/work",
      model: "sonnet",
      maxTurns: 9,
      maxBudgetUsd: 1.5,
      permissionMode: "dontAsk",
      skills: ["tdd"],
      outputFormat: { type: "json_schema", schema },
    })
    expect(log.read(runId).find(ev => ev.kind === "node.finished" && ev.nodeId === "a1")).toMatchObject({
      output: { summary: "fixed" },
      costUsd: 0.25,
      sessionId: "s1",
    })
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
})
