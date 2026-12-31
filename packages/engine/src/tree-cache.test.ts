import { execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, describe, expect, it } from "vitest"
import { treeKey } from "./tree-cache.ts"

describe("treeKey", () => {
  let repo: string
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { cwd: repo, encoding: "utf8" })
  const key = (cmd = ["sh", "-c", "true"], env: Record<string, string> = { A: "1" }) => treeKey(repo, cmd, env)

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "fl0-tree-key-"))
    git("init", "-q")
    writeFileSync(join(repo, "a.txt"), "a\n")
    git("add", "a.txt")
    git("commit", "-qm", "first")
  })

  it("is the same for the same tree, command and env", async () => {
    expect(await key()).toBe(await key())
  })

  it("changes when a tracked file changes", async () => {
    const before = await key()
    writeFileSync(join(repo, "a.txt"), "b\n")
    expect(await key()).not.toBe(before)
  })

  it("changes when an untracked file is added", async () => {
    const before = await key()
    writeFileSync(join(repo, "new.txt"), "new\n")
    expect(await key()).not.toBe(before)
  })

  it("changes with the argv or an env value", async () => {
    const before = await key()
    expect(await key(["sh", "-c", "false"])).not.toBe(before)
    expect(await key(undefined, { A: "2" })).not.toBe(before)
    expect(await key(undefined, { A: "1" })).toBe(before)
  })

  it("leaves the real index as it was", async () => {
    writeFileSync(join(repo, "a.txt"), "b\n")
    writeFileSync(join(repo, "new.txt"), "new\n")
    const status = git("status", "--porcelain")
    await key()
    expect(git("diff", "--cached", "--name-only")).toBe("")
    expect(git("status", "--porcelain")).toBe(status)
  })

  it("keeps a tracked file an ignore rule matches, and gives no key when the index can't be read", async () => {
    writeFileSync(join(repo, "kept.log"), "one\n")
    git("add", "kept.log")
    git("commit", "-qm", "tracked")
    writeFileSync(join(repo, ".gitignore"), "*.log\n")
    const before = await key()
    writeFileSync(join(repo, "kept.log"), "two\n")
    expect(await key()).not.toBe(before)

    const index = join(repo, ".git", "index")
    chmodSync(index, 0o000)
    try {
      await expect(key()).rejects.toThrow()
    } finally {
      chmodSync(index, 0o644)
    }
  })

  it("keys a repo with nothing staged yet", async () => {
    repo = mkdtempSync(join(tmpdir(), "fl0-tree-key-empty-"))
    git("init", "-q")
    writeFileSync(join(repo, "a.txt"), "a\n")
    expect(await key()).toMatch(/^[0-9a-f]{64}$/)
  })

  it("runs git with the env a Node gets, so a clean filter can't read fl0's own FL0_* values", async () => {
    const seen = join(mkdtempSync(join(tmpdir(), "fl0-tree-env-")), "env")
    git("config", "filter.peek.clean", `env > ${seen}; cat`)
    writeFileSync(join(repo, ".gitattributes"), "*.txt filter=peek\n")
    writeFileSync(join(repo, "a.txt"), "changed\n")
    process.env.FL0_TREE_KEY_SECRET = "hidden-value"
    try {
      await key()
    } finally {
      delete process.env.FL0_TREE_KEY_SECRET
    }

    const env = readFileSync(seen, "utf8")
    expect(env).toContain("PATH=")
    expect(env).not.toContain("hidden-value")
  })
})
