import { createHash } from "node:crypto"
import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { execa } from "execa"
import { nodeEnv } from "./node-env.ts"

// The worktree's tree as `git add -A` would stage it, untracked files included, built in a throwaway index so the real one is untouched.
export async function worktreeTree(cwd: string): Promise<string> {
  // The env a Node's command gets, so a clean filter or fsmonitor git starts can't read fl0's own FL0_* values.
  const git = (args: string[], env: Record<string, string> = {}) => execa("git", args, { cwd, env: { ...nodeEnv(), ...env }, extendEnv: false, stdin: "ignore" }).then(r => r.stdout.trim())
  const real = await git(["rev-parse", "--git-path", "index"])
  const dir = await mkdtemp(join(tmpdir(), "fl0-tree-index-"))
  const index = join(dir, "index")
  try {
    // Starting from a copy of the real index lets git skip files whose stat hasn't changed, and keeps tracked files an ignore rule matches.
    // Only a missing index (a repo with nothing staged yet) starts empty; any other failure has no key, so the command runs.
    const from = isAbsolute(real) ? real : join(cwd, real)
    const copied = await copyFile(from, index).then(() => true, (err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") throw err
      return false
    })
    // The copy keeps the real index's mtime, or git takes a file edited in the same second for unchanged ("racy git") and skips hashing it.
    if (copied) {
      const { atime, mtime } = await stat(from)
      await utimes(index, atime, mtime)
    }
    const env = { GIT_INDEX_FILE: index }
    await git(["add", "-A"], env)

    return await git(["write-tree"], env)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// What a `cache: "tree"` Node's result is reused by: the worktree's tree, the filled-in argv, and the env fl0 adds, keys sorted.
export async function treeKey(cwd: string, cmd: string[], env: Record<string, string>): Promise<string> {
  const tree = await worktreeTree(cwd)
  const sorted = Object.fromEntries(Object.entries(env).sort(([a], [b]) => a.localeCompare(b)))

  return createHash("sha256").update(JSON.stringify({ tree, cmd, env: sorted })).digest("hex")
}
