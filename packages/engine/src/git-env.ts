import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"
import { nodeQuery } from "./node-env.ts"
import { AgentExecutor as SdkAgentExecutor, type AgentExecutorOptions, type QueryFn } from "./executors/agent.ts"

// Who a Run's commits are by: the App fl0 acts as on GitHub, one for the whole process (ADR 0004).
let committer: { name: string; email: string } | undefined

// Set when a Run's worktree opens; undefined leaves commits to git config, as when fl0 has no App.
export function commitAs(identity: { name: string; email: string } | undefined) {
  committer = identity
}

// The identity last set, which a lookup that fails falls back on: one Run's failed call must not unset it for Runs under way.
export const commitIdentity = () => committer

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
  // These beat user.name and user.email from any config or -c, so a commit, merge or rebase in a Run never carries the machine's identity.
  if (committer) Object.assign(env, { GIT_AUTHOR_NAME: committer.name, GIT_AUTHOR_EMAIL: committer.email, GIT_COMMITTER_NAME: committer.name, GIT_COMMITTER_EMAIL: committer.email })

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
    const extra = options.chatgpt?.extraEnv
    super({
      ...options,
      query: options.query ? draftCommitQuery(options.query) : draftCommitQuery(nodeQuery(sdkQuery), { inheritEnv: true }),
      // Read as each Node starts: the identity is only known once a Run's worktree has opened.
      chatgpt: { ...options.chatgpt, extraEnv: () => ({ ...draftCommitEnv(), ...(typeof extra === "function" ? extra() : extra) }) },
    })
  }
}
