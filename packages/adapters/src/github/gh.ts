import { execa } from "execa"

export type GhResult = { exitCode: number; stdout: string; stderr: string }

// One call of the gh CLI. Tests pass a stub in its place.
export type Gh = (args: string[], env?: Record<string, string>) => Promise<GhResult>

export const execaGh: Gh = async (args, env = {}) => {
  const result = await execa("gh", args, {
    reject: false,
    env: { GH_PROMPT_DISABLED: "1", NO_COLOR: "1", ...env },
  })

  return { exitCode: result.exitCode ?? 1, stdout: result.stdout, stderr: result.stderr }
}

export class GhError extends Error {
  constructor(args: string[], result: GhResult) {
    // Only the subcommand is named: bodies in later args may be long.
    super(`gh ${args.slice(0, 2).join(" ")} exited ${result.exitCode}: ${(result.stderr || result.stdout).trim().slice(-500)}`)
  }
}

// Reads owner/repo from a git remote URL, including SSH host aliases such as git@me.github.com:owner/repo.git.
export function repoFromRemote(url: string): string | undefined {
  return /[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1]
}
