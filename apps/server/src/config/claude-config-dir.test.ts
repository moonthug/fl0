import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { AgentExecutor, Engine, JudgeExecutor, MemoryEventLog, SharedFolder, SkillLibrary, basicExecutors } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Project } from "../project.ts"
import { claudeFlowSuggest } from "../suggest-flow.ts"
import { claudeSuggest } from "../suggest.ts"

const seen: (Options | undefined)[] = []
// Stands in for the SDK, so each caller's own default query is the one watched; one answer fits agents, judges and suggestions.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: async function* (params: { options?: Options }) {
    seen.push(params.options)
    yield { type: "system", subtype: "init", skills: [] } as unknown as SDKMessage
    yield { type: "result", subtype: "success", is_error: false, result: "an answer", session_id: "s", total_cost_usd: 0, structured_output: { choice: "yes", reasoning: "r" } } as unknown as SDKMessage
  },
}))

// What Claude Code is started with: the env a call passes replaces process.env, and one that passes none inherits it.
const claudeDir = (options?: Options) => (options?.env ?? process.env).CLAUDE_CONFIG_DIR

const at = { x: 0, y: 0 }
const flow = (node: Record<string, unknown>) => Flow.parse({
  id: "t", name: "T", version: 1, policy: { budgetUsd: 1 },
  nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, { id: "n", label: "N", ...at, ...node }, { id: "done", type: "end", label: "Done", ...at }],
  edges: [{ id: "s-n", from: { node: "start", port: "out" }, to: { node: "n", port: "in" } }, { id: "n-done", from: { node: "n", port: node.type === "decision" ? "yes" : "out" }, to: { node: "done", port: "in" } }],
})

describe("claude.configDir, loaded as fl0 starts", () => {
  const before = { ...process.env }
  let dir: string

  beforeEach(async () => {
    seen.length = 0
    dir = mkdtempSync(join(tmpdir(), "fl0-claude-dir-"))
    writeFileSync(join(dir, "fl0.yaml"), "claude:\n  configDir: ~/.claude-team\n")
    // As a shell that sets no CLAUDE_CONFIG_DIR, started in the folder.
    delete process.env.CLAUDE_CONFIG_DIR
    process.env.FL0_CWD = dir
    vi.resetModules()
    await import("./load.ts")
  })
  afterEach(() => {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name]
    Object.assign(process.env, before)
  })

  it("reaches an agent node's Agent SDK call", async () => {
    mkdirSync(join(dir, "skills/.claude-plugin"), { recursive: true })
    writeFileSync(join(dir, "skills/.claude-plugin/plugin.json"), JSON.stringify({ name: "fl0" }))
    const agent = new AgentExecutor({ library: new SkillLibrary(join(dir, "skills")) })
    const engine = new Engine({ log: new MemoryEventLog(), executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(dir) })

    expect((await engine.run(engine.start(flow({ type: "agent", prompt: "Go", output: { type: "object" } }), {}))).status).toBe("succeeded")
    expect(claudeDir(seen[0])).toBe(join(homedir(), ".claude-team"))
  })

  it("reaches a judge decision's Agent SDK call", async () => {
    const engine = new Engine({ log: new MemoryEventLog(), executors: { ...basicExecutors, decision: new JudgeExecutor() }, workspaces: new SharedFolder(dir) })

    expect((await engine.run(engine.start(flow({ type: "decision", mode: "judge", rubric: "Small enough?" }), {}))).status).toBe("succeeded")
    expect(claudeDir(seen[0])).toBe(join(homedir(), ".claude-team"))
  })

  it("reaches both kinds of suggestion", async () => {
    const signal = new AbortController().signal
    await claudeSuggest()({ system: "rules", prompt: "ask", model: "claude-haiku-5-5", signal })
    await claudeFlowSuggest()({ system: "rules", prompt: "ask", model: "claude-haiku-5-5", budgetUsd: 0.1, signal, onText: () => {} })

    expect(seen.map(claudeDir)).toEqual([join(homedir(), ".claude-team"), join(homedir(), ".claude-team")])
  })

  it("reaches the server fl0 up starts, which loads the same folder", () => {
    const env = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }
    const project = new Project(dir, { env, home: join(dir, "fl0-home") })
    const serverEnv = project["serverEnv"](4317)

    expect(serverEnv).toMatchObject({ CLAUDE_CONFIG_DIR: join(homedir(), ".claude-team"), FL0_CWD: realpathSync(dir) })
  })
})

describe("every entry point", () => {
  it.each(["cli.ts", "server.ts"])("imports the config before anything else, in %s", file => {
    const source = readFileSync(resolve(import.meta.dirname, "..", file), "utf8")

    expect(source.match(/^import .*$/m)?.[0]).toMatch(/"\.\/config\/load\.ts"$/)
  })
})
