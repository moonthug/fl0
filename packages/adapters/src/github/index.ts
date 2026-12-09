import { defineAdapter } from "../adapter.ts"
import { GithubClient, type GithubOptions } from "./client.ts"
import { githubOps } from "./ops.ts"
import { githubTriggers } from "./triggers.ts"

export type { GithubOptions } from "./client.ts"
export type { Gh, GhResult } from "./gh.ts"
export { parseCommand } from "./triggers.ts"
export { summarise } from "./ops.ts"

// Talks to GitHub through the gh CLI, as the user's own gh login, so fl0 holds no token of its own.
export function createGithub(options: GithubOptions = {}) {
  const client = new GithubClient(options)
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const now = options.now ?? Date.now
  const onError = options.onError ?? ((err: Error) => console.error(`github trigger: ${err.message}`))

  return defineAdapter({
    id: "github",
    connect: () => client.connect(),
    triggers: githubTriggers(client, { intervalMs: options.pollMs ?? 60_000, onError }),
    ops: githubOps(client, sleep, now),
  })
}

export const github = createGithub()
