import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"
import { nodeQuery } from "./node-env.ts"
import { AgentExecutor as SdkAgentExecutor, type AgentExecutorOptions, type QueryFn } from "./executors/agent.ts"

// Run commits are drafts and the github adapter decides how they reach GitHub, so nothing in a run waits on a signing prompt.
export function draftCommitEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const n = Number(base.GIT_CONFIG_COUNT) || 0
  const env: Record<string, string> = {}
  for (let i = 0; i < n; i++) {
    env[`GIT_CONFIG_KEY_${i}`] = base[`GIT_CONFIG_KEY_${i}`] ?? ""
    env[`GIT_CONFIG_VALUE_${i}`] = base[`GIT_CONFIG_VALUE_${i}`] ?? ""
  }
  env[`GIT_CONFIG_KEY_${n}`] = "commit.gpgsign"
  env[`GIT_CONFIG_VALUE_${n}`] = "false"
  env[`GIT_CONFIG_KEY_${n + 1}`] = "tag.gpgsign"
  env[`GIT_CONFIG_VALUE_${n + 1}`] = "false"
  env.GIT_CONFIG_COUNT = String(n + 2)

  return env
}

// Adds only the GIT_CONFIG_* pairs, so a wrapped query's own env (tracedQuery's TRACEPARENT) wins; inheritEnv is for the raw SDK, whose env replaces process.env.
export const draftCommitQuery = (query: QueryFn, { inheritEnv = false } = {}): QueryFn => params => {
  const env = { ...(inheritEnv && process.env), ...params.options?.env }

  return query({ ...params, options: { ...params.options, env: { ...env, ...draftCommitEnv({ ...process.env, ...params.options?.env }) } } })
}

// The engine's AgentExecutor: every agent in a run gets signing off, whatever query it is given.
export class AgentExecutor extends SdkAgentExecutor {
  constructor(options: AgentExecutorOptions) {
    super({
      ...options,
      query: options.query ? draftCommitQuery(options.query) : draftCommitQuery(nodeQuery(sdkQuery), { inheritEnv: true }),
      chatgpt: { ...options.chatgpt, extraEnv: { ...draftCommitEnv(), ...options.chatgpt?.extraEnv } },
    })
  }
}
