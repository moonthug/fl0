import { describe, expect, it } from "vitest"
import { PROVIDERS, providerOf } from "./providers.ts"
import { CLAUDE_MODELS } from "./suggest.ts"
import { validateFlow } from "./validate.ts"

const at = { x: 0, y: 0 }
const output = { type: "object" }

function flow(agent: Record<string, unknown>) {
  return {
    id: "f", name: "F", version: 1, policy: { budgetUsd: 5 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
      { id: "work", type: "agent", label: "Work", prompt: "Do it", output, ...at, ...agent },
      { id: "done", type: "end", label: "Done", outcome: "succeeded", ...at },
    ],
    edges: [{ id: "e1", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }, { id: "e2", from: { node: "work", port: "out" }, to: { node: "done", port: "in" } }],
  }
}

const messages = (result: ReturnType<typeof validateFlow>) => (result.ok ? [] : result.issues.map(i => i.message))

describe("providers", () => {
  it("knows Claude and ChatGPT, each with an icon and suggested models", () => {
    expect(PROVIDERS.map(p => p.id)).toEqual(["claude", "chatgpt"])
    for (const p of PROVIDERS) expect(p.icon && p.models.length).toBeTruthy()
  })

  it("offers Claude the models suggestions offer", () => {
    expect(providerOf({}).models).toEqual([...CLAUDE_MODELS])
  })

  it("is Claude when a node names none", () => {
    expect(providerOf({}).id).toBe("claude")
    expect(providerOf({ provider: "chatgpt" }).id).toBe("chatgpt")
  })
})

describe("validating an agent's provider", () => {
  it("accepts a node with no provider, as every existing Flow has", () => {
    expect(validateFlow(flow({})).ok).toBe(true)
  })

  it("accepts chatgpt with tools it can honour", () => {
    expect(validateFlow(flow({ provider: "chatgpt", tools: ["Read", "Glob", "Grep"] })).ok).toBe(true)
  })

  it("refuses a provider fl0 doesn't know", () => {
    const result = validateFlow(flow({ provider: "nope" }))
    expect(result.ok).toBe(false)
    expect(result.ok || result.issues[0]!.path).toBe("nodes.1.provider")
  })

  it("refuses a tool the provider can't honour, naming the ones it can", () => {
    expect(messages(validateFlow(flow({ provider: "chatgpt", tools: ["Read", "mcp__jira__search"] })))).toEqual([
      'chatgpt can\'t use tool "mcp__jira__search"; it takes Read, Glob, Grep, Edit, Write, Bash, Skill',
    ])
  })

  it("leaves Claude's tools as they are, MCP tools included", () => {
    expect(validateFlow(flow({ tools: ["Read", "mcp__jira__search"] })).ok).toBe(true)
  })
})
