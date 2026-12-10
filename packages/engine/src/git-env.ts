import type { QueryFn } from "./executors/agent.ts"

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

// The SDK's env replaces process.env rather than extending it, so the process's env is spread in first.
export const draftCommitQuery = (query: QueryFn): QueryFn => params => {
  const env = { ...process.env, ...params.options?.env } as Record<string, string | undefined>

  return query({ ...params, options: { ...params.options, env: { ...env, ...draftCommitEnv(env) } } })
}
