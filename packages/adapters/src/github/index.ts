import { siGithub } from "simple-icons"
import { defineAdapter } from "../adapter.ts"
import { checkGithub } from "./check.ts"
import { GithubClient, type GithubOptions } from "./client.ts"
import { githubOps } from "./ops.ts"
import { githubSettings } from "./settings.ts"
import { githubTriggers } from "./triggers.ts"

export type { GithubOptions, Git, SignCommits } from "./client.ts"
export { GithubApp, type Identity } from "./app.ts"
export type { Gh, GhResult } from "./gh.ts"
export { parseCommand } from "./triggers.ts"
export { summarise } from "./ops.ts"
export { githubSettings, type GithubSettings } from "./settings.ts"
export { checkGithub } from "./check.ts"

// Talks to GitHub through the gh CLI, as fl0's GitHub App when FL0_GITHUB_APP_* is set, else as a gh login.
export function createGithub(options: GithubOptions = {}) {
  const client = new GithubClient(options)
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const now = options.now ?? Date.now
  const onError = options.onError ?? ((err: Error) => console.error(`github trigger: ${err.message}`))

  const adapter = defineAdapter({
    id: "github",
    icon: { viewBox: "0 0 24 24", body: `<path d="${siGithub.path}"/>` },
    settings: githubSettings,
    connect: () => client.connect(),
    check: () => checkGithub(options),
    triggers: githubTriggers(client, { intervalMs: options.pollMs ?? 60_000, onError }),
    ops: githubOps(client, sleep, now),
  })

  // The env a run's worktree fetches its base with (ADR 0004).
  // And who a run's commits are by, before the push op sends them.
  return { ...adapter, fetchEnv: (remoteUrl: string) => client.fetchEnv(remoteUrl), identity: () => client.appIdentity() }
}

export const github = createGithub()
