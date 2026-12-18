import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { AgentExecutor, Engine, MemoryEventLog, SharedFolder, SkillLibrary, basicExecutors } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Fl0Config } from "./index.ts"

const seen: (Options | undefined)[] = []
// Stands in for the SDK, so the engine's own default query is the one watched.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: async function* (params: { options?: Options }) {
    seen.push(params.options)
    yield { type: "system", subtype: "init", skills: [] } as unknown as SDKMessage
    yield { type: "result", subtype: "success", session_id: "s", total_cost_usd: 0, structured_output: {} } as unknown as SDKMessage
  },
}))

const flow = Flow.parse({
  id: "t", name: "T", version: 1, policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
    { id: "a", type: "agent", label: "Agent", prompt: "Go", output: { type: "object" }, x: 0, y: 0 },
  ],
  edges: [{ id: "s-a", from: "start", to: "a" }],
})

describe("claude.configDir", () => {
  const saved = process.env.CLAUDE_CONFIG_DIR
  beforeEach(() => {
    // As a shell that sets no CLAUDE_CONFIG_DIR.
    delete process.env.CLAUDE_CONFIG_DIR
    seen.length = 0
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = saved
  })

  it("reaches an agent node's Agent SDK call as CLAUDE_CONFIG_DIR", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-claude-dir-"))
    writeFileSync(join(dir, "fl0.yaml"), "claude:\n  configDir: ~/.claude-work\n")
    mkdirSync(join(dir, "skills/.claude-plugin"), { recursive: true })
    writeFileSync(join(dir, "skills/.claude-plugin/plugin.json"), JSON.stringify({ name: "fl0" }))

    // Only this one variable is applied, so the test leaves the rest of process.env as it found it.
    const config = Fl0Config.load({ cwd: dir, env: {}, home: "/home/someone" })
    const applied: NodeJS.ProcessEnv = {}
    config.apply(applied)
    process.env.CLAUDE_CONFIG_DIR = applied.CLAUDE_CONFIG_DIR

    const agent = new AgentExecutor({ library: new SkillLibrary(join(dir, "skills")) })
    const engine = new Engine({ log: new MemoryEventLog(), executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(dir) })
    expect((await engine.run(engine.start(flow, {}))).status).toBe("succeeded")

    expect(seen[0]?.env?.CLAUDE_CONFIG_DIR).toBe("/home/someone/.claude-work")
  })
})
