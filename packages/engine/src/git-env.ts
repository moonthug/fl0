import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"
import { nodeQuery } from "./node-env.ts"
import { AgentExecutor as SdkAgentExecutor, type AgentExecutorOptions, type QueryFn } from "./executors/agent.ts"

export type CommitIdentity = { name: string; email: string }

// Who a Run's commits are by: the App fl0 acts as on GitHub (ADR 0004), given as the engine is built, as itself or as how to ask for it.
let committer: CommitIdentity | (() => Promise<CommitIdentity | undefined>) | undefined
// The last answer, which a lookup that fails falls back on: one failed call must not hand a Run under way to git config.
let lastKnown: CommitIdentity | undefined

// Undefined leaves commits to git config, as when fl0 has no App.
export function commitAs(identity: CommitIdentity | (() => Promise<CommitIdentity | undefined>) | undefined) {
  committer = identity
  lastKnown = undefined
}

// Asked as each Node starts, in a worktree or a shared folder, so no Run's identity depends on what ran before it.
export async function commitIdentity(): Promise<CommitIdentity | undefined> {
  if (typeof committer !== "function") return committer
  lastKnown = await committer().catch(() => lastKnown)

  return lastKnown
}

// Whether Nodes are given the App's identity as GIT_AUTHOR_* and GIT_COMMITTER_*, for recording the names they get.
export const commitsAsSomeone = () => committer !== undefined

export const identityEnv = (identity: CommitIdentity | undefined) =>
  identity && { GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email }

// What a Node's git gets: signing off, and the App as author and committer, which beat user.name and user.email from any config or -c.
export async function commitEnv(base: NodeJS.ProcessEnv = process.env): Promise<Record<string, string>> {
  return { ...draftCommitEnv(base), ...identityEnv(await commitIdentity()) }
}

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
// The query is called at once, inside its caller's trace context, so the identity is the one AgentExecutor asked for just before.
export const draftCommitQuery = (query: QueryFn, { inheritEnv = false } = {}): QueryFn => params => {
  const env = { ...(inheritEnv && process.env), ...params.options?.env }
  const identity = typeof committer === "function" ? lastKnown : committer

  return query({ ...params, options: { ...params.options, env: { ...env, ...draftCommitEnv({ ...process.env, ...params.options?.env }), ...identityEnv(identity) } } })
}

// The engine's AgentExecutor: every agent in a run gets signing off, whatever query it is given.
export class AgentExecutor extends SdkAgentExecutor {
  constructor(options: AgentExecutorOptions) {
    const extra = options.chatgpt?.extraEnv
    super({
      ...options,
      query: options.query ? draftCommitQuery(options.query) : draftCommitQuery(nodeQuery(sdkQuery), { inheritEnv: true }),
      // Read as each Node starts, when the App is asked who commits.
      chatgpt: { ...options.chatgpt, extraEnv: async () => ({ ...(await commitEnv()), ...(typeof extra === "function" ? await extra() : extra) }) },
    })
  }

  // Asks the App who commits before the Node's query starts, since the query's own wrapper can't wait.
  override async run(...args: Parameters<SdkAgentExecutor["run"]>) {
    await commitIdentity()

    return super.run(...args)
  }
}
