import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { Flow } from "@fl0/graph"
import { describe, expect, it, vi } from "vitest"
import { AgentExecutor, Engine, MemoryEventLog, SharedFolder, SkillLibrary, basicExecutors, type QueryFn } from "./index.ts"

const seen: (Options | undefined)[] = []
const answer = async function* (params: { options?: Options }) {
  seen.push(params.options)
  yield { type: "system", subtype: "init", skills: [] } as unknown as SDKMessage
  yield { type: "result", subtype: "success", session_id: "s", total_cost_usd: 0, structured_output: {} } as unknown as SDKMessage
}
// Stands in for the SDK, so the default query can be watched too.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: (params: { options?: Options }) => answer(params) }))

const flow = Flow.parse({
  id: "t", name: "T", version: 1, policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
    { id: "a", type: "agent", label: "Agent", prompt: "Go", output: { type: "object" }, x: 0, y: 0 },
  ],
  edges: [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }],
})

async function runAgent(query?: QueryFn) {
  seen.length = 0
  const dir = mkdtempSync(join(tmpdir(), "fl0-agent-env-"))
  mkdirSync(join(dir, "skills", ".claude-plugin"), { recursive: true })
  writeFileSync(join(dir, "skills", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "fl0" }))
  const agent = new AgentExecutor({ library: new SkillLibrary(join(dir, "skills")), ...(query && { query }) })
  const engine = new Engine({ log: new MemoryEventLog(), executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(dir) })
  expect((await engine.run(engine.start(flow, {}))).status).toBe("succeeded")

  const env = seen[0]?.env as Record<string, string | undefined>
  const pairs = Object.fromEntries(Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]))

  return { env, pairs }
}

describe("an agent in a run", () => {
  it("gets signing off from the engine's AgentExecutor, with the default query keeping process.env", async () => {
    const { env, pairs } = await runAgent()

    expect(pairs).toMatchObject({ "commit.gpgsign": "false", "tag.gpgsign": "false" })
    expect(env.PATH).toBe(process.env.PATH)
  })

  it("gets signing off with a query of its own, which is given only the pairs", async () => {
    const { env, pairs } = await runAgent(params => answer(params))

    expect(pairs).toMatchObject({ "commit.gpgsign": "false", "tag.gpgsign": "false" })
    expect(env.PATH).toBeUndefined()
  })
})
