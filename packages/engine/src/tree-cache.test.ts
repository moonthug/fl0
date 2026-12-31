import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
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
})
