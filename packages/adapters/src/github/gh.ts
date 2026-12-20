import { execa } from "execa"

export type GhResult = { exitCode: number; stdout: string; stderr: string }

// One call of the gh CLI. Tests pass a stub in its place.
export type Gh = (args: string[], env?: Record<string, string>, opts?: { signal?: AbortSignal }) => Promise<GhResult>

export const execaGh: Gh = async (args, env = {}, opts = {}) => {
  // An aborted node kills its gh, so a call it gave up on can't land after its retry has started.
  opts.signal?.throwIfAborted()
  const result = await execa("gh", args, {
    reject: false,
    env: { GH_PROMPT_DISABLED: "1", NO_COLOR: "1", ...env },
    ...(opts.signal && { cancelSignal: opts.signal }),
  })
  if (result.isCanceled) throw opts.signal?.reason ?? new Error("gh was cancelled")

  // Only a gh that couldn't be spawned gets the shell's "command not found" code; a killed gh keeps its own error.
  if (result.code === "ENOENT") return { exitCode: 127, stdout: "", stderr: "gh not found on PATH" }

  return { exitCode: result.exitCode ?? 1, stdout: result.stdout, stderr: result.stderr }
}

// Exit 127 is the shell's "command not found", from execaGh or a launcher's sh.
export const ghMissing = (r: GhResult) => r.exitCode === 127

export const GH_MISSING = "github: gh can't be run (not found on PATH, exit 127); install gh or re-cut the release so the launcher records it"

export class GhError extends Error {
  constructor(args: string[], result: GhResult) {
    // Only the subcommand is named: bodies in later args may be long.
    super(ghMissing(result) ? GH_MISSING : `gh ${args.slice(0, 2).join(" ")} exited ${result.exitCode}: ${(result.stderr || result.stdout).trim().slice(-500)}`)
  }
}

// Reads owner/repo from a git remote URL, including SSH host aliases such as git@me.github.com:owner/repo.git.
export function repoFromRemote(url: string): string | undefined {
  return /[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1]
}
