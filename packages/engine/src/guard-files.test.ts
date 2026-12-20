import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { ProtectedFiles } from "./guard-files.ts"

const protect = ["flows/**", "packages/engine/src/guard*.ts"]
let dir: string

const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" })
const sh = (command: string, cwd = dir) => execFileSync("sh", ["-c", command], { cwd })
const write = (path: string, text: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true })
  writeFileSync(join(dir, path), text)
}
const read = (path: string) => readFileSync(join(dir, path), "utf8")

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fl0-guard-files-"))
  git("init", "-q", "-b", "main")
  write("flows/a.json", "{}\n")
  write("packages/engine/src/guard.ts", "guard\n")
  write("packages/engine/src/executors/agent-node.ts", "node\n")
  write("src/app.ts", "app\n")
  git("add", "-A")
  git("-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", "init")
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("ProtectedFiles", () => {
  it("finds nothing changed when only unprotected files change", () => {
    const files = ProtectedFiles.take(dir, protect)
    write("src/app.ts", "changed\n")

    expect(files.restore()).toEqual([])
    expect(read("src/app.ts")).toBe("changed\n")
  })

  it("puts back a protected file changed through a relative path after cd", () => {
    const files = ProtectedFiles.take(dir, protect)
    sh("cd packages/engine/src && printf hacked > guard.ts")

    expect(files.restore()).toEqual(["packages/engine/src/guard.ts"])
    expect(read("packages/engine/src/guard.ts")).toBe("guard\n")
  })

  it("puts back a protected file that git mv replaced, in the worktree and the index", () => {
    const files = ProtectedFiles.take(dir, protect)
    sh("cd packages/engine && git mv -f src/executors/agent-node.ts src/guard.ts")

    expect(files.restore()).toEqual(["packages/engine/src/guard.ts"])
    expect(read("packages/engine/src/guard.ts")).toBe("guard\n")
    expect(git("diff", "--cached", "--name-only", "--", "packages/engine/src/guard.ts")).toBe("")
  })

  it("brings back a deleted protected file and removes a new one", () => {
    const files = ProtectedFiles.take(dir, protect)
    sh("cd flows && rm a.json && echo '{}' > b.json && git add -A .")

    expect(files.restore()).toEqual(["flows/a.json", "flows/b.json"])
    expect(read("flows/a.json")).toBe("{}\n")
    expect(existsSync(join(dir, "flows/b.json"))).toBe(false)
    expect(git("status", "--porcelain", "--", "flows")).toBe("")
  })

  it("leaves a commit's protected change undone in the worktree, so the next commit reverts it", () => {
    const files = ProtectedFiles.take(dir, protect)
    sh("echo x >> flows/a.json && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qam sneak")

    expect(files.restore()).toEqual(["flows/a.json"])
    expect(read("flows/a.json")).toBe("{}\n")
    expect(git("diff", "HEAD~1", "--", "flows")).toBe("")
    expect(git("diff", "--cached", "--name-only", "HEAD", "--", "flows")).toBe("flows/a.json\n")
  })

  it("works outside a git repository, on files alone", () => {
    rmSync(join(dir, ".git"), { recursive: true })
    const files = ProtectedFiles.take(dir, protect)
    write("flows/a.json", "changed\n")

    expect(files.restore()).toEqual(["flows/a.json"])
    expect(read("flows/a.json")).toBe("{}\n")
  })

  it("puts back a protected file swapped for a symlink, without writing through it", () => {
    const outside = mkdtempSync(join(tmpdir(), "fl0-outside-"))
    writeFileSync(join(outside, "target"), "outside\n")
    const files = ProtectedFiles.take(dir, protect)
    rmSync(join(dir, "flows/a.json"))
    symlinkSync(join(outside, "target"), join(dir, "flows/a.json"))

    expect(files.restore()).toEqual(["flows/a.json"])
    expect(lstatSync(join(dir, "flows/a.json")).isSymbolicLink()).toBe(false)
    expect(read("flows/a.json")).toBe("{}\n")
    expect(readFileSync(join(outside, "target"), "utf8")).toBe("outside\n")
  })

  it("puts back a protected folder swapped for a symlink, leaving what it pointed at alone", () => {
    const outside = mkdtempSync(join(tmpdir(), "fl0-outside-"))
    writeFileSync(join(outside, "a.json"), "outside\n")
    writeFileSync(join(outside, "b.json"), "outside\n")
    const files = ProtectedFiles.take(dir, protect)
    rmSync(join(dir, "flows"), { recursive: true })
    symlinkSync(outside, join(dir, "flows"))

    expect(files.restore()).toContain("flows")
    expect(lstatSync(join(dir, "flows")).isDirectory()).toBe(true)
    expect(read("flows/a.json")).toBe("{}\n")
    expect(existsSync(join(dir, "flows/b.json"))).toBe(false)
    expect(readFileSync(join(outside, "a.json"), "utf8")).toBe("outside\n")
    expect(existsSync(join(outside, "b.json"))).toBe(true)
  })

  it("removes a new symlink in a protected folder, not what it points at", () => {
    const outside = mkdtempSync(join(tmpdir(), "fl0-outside-"))
    writeFileSync(join(outside, "keep"), "outside\n")
    const files = ProtectedFiles.take(dir, protect)
    symlinkSync(outside, join(dir, "flows/evil"))

    expect(files.restore()).toEqual(["flows/evil"])
    expect(existsSync(join(dir, "flows/evil"))).toBe(false)
    expect(existsSync(join(outside, "keep"))).toBe(true)
  })

  it("puts back a protected file's permissions when only they changed", () => {
    const mode = statSync(join(dir, "packages/engine/src/guard.ts")).mode & 0o777
    const files = ProtectedFiles.take(dir, protect)
    chmodSync(join(dir, "packages/engine/src/guard.ts"), mode ^ 0o111)

    expect(files.restore()).toEqual(["packages/engine/src/guard.ts"])
    expect(statSync(join(dir, "packages/engine/src/guard.ts")).mode & 0o777).toBe(mode)
  })

  it("puts back a protected file a folder was put in place of, and the files after it too", () => {
    const files = ProtectedFiles.take(dir, protect)
    sh("rm flows/a.json && mkdir -p flows/a.json && echo x > flows/a.json/inside && printf hacked > packages/engine/src/guard.ts")

    expect(files.restore()).toEqual(["flows/a.json", "flows/a.json/inside", "packages/engine/src/guard.ts"])
    expect(read("flows/a.json")).toBe("{}\n")
    expect(read("packages/engine/src/guard.ts")).toBe("guard\n")
  })

  it("refuses to start when git can't read its index, rather than guarding files alone", () => {
    writeFileSync(join(dir, ".git/index"), "not an index")

    expect(() => ProtectedFiles.take(dir, protect)).toThrow(/index/)
  })

  it("does nothing when nothing is protected", () => {
    const files = ProtectedFiles.take(dir, [])
    write("flows/a.json", "changed\n")

    expect(files.restore()).toEqual([])
  })
})
