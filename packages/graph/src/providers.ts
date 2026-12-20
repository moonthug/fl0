// The LLMs an agent node can run on. Browser-safe: the canvas reads it for the dropdown, validate for the rules.

export const PROVIDER_IDS = ["claude", "chatgpt"] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]

export type ProviderInfo = {
  id: ProviderId
  label: string
  // A key the canvas maps to an icon of its own.
  icon: string
  // Suggestions for the model field, Claude's the same as CLAUDE_MODELS; any model the provider accepts still works.
  models: string[]
  // The fl0 tool names it honours, or "any" for every Claude Code tool name, MCP tools included.
  tools: readonly string[] | "any"
}

export const PROVIDERS: readonly ProviderInfo[] = [
  { id: "claude", label: "Claude", icon: "claude", models: ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"], tools: "any" },
  // Codex maps fl0's tool names onto its sandbox; Skill puts the skill's text in the prompt.
  { id: "chatgpt", label: "ChatGPT", icon: "chatgpt", models: ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.1-terra", "gpt-6-luna"], tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "Skill"] },
]

export const DEFAULT_PROVIDER: ProviderId = "claude"

export function providerOf(node: { provider?: string }): ProviderInfo {
  return PROVIDERS.find(p => p.id === (node.provider ?? DEFAULT_PROVIDER)) ?? PROVIDERS[0]!
}
