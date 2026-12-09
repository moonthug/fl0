import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Releases } from "./releases.ts"

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()

// Writes the marker into the folder it runs in, so a test can see where checks ran.
const markCheck = ["node", "-e", "require('fs').writeFileSync('checked', process.cwd())"]

describe("Releases", () => {
  let dir: string, repo: string, home: string

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fl0-releases-")))
    repo = join(dir, "fl0")
    home = join(dir, "home")
    execFileSync("git", ["init", "-q", "-b", "main", repo])
    for (const [key, value] of [["user.name", "fl0 test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"], ["tag.gpgsign", "false"]]) {
      git(repo, "config", key!, value!)
    }
    commit("one")
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function commit(version: string) {
    writeFileSync(join(repo, "version.txt"), version)
    git(repo, "add", ".")
    git(repo, "commit", "-qm", version)
  }

  const releases = (checks: string[][] = [markCheck]) => new Releases({ home, repo, checks })

  it("tags HEAD, checks it out in its own folder, runs the checks there and pins it", () => {
    const head = git(repo, "rev-parse", "HEAD")

    const { tagged, dir: release } = releases().release("v0.1")

    expect(tagged).toBe(true)
    expect(release).toBe(join(home, "releases", "v0.1"))
    expect(git(repo, "rev-parse", "v0.1^{commit}")).toBe(head)
    expect(git(release, "rev-parse", "HEAD")).toBe(head)
    expect(readFileSync(join(release, "checked"), "utf8")).toBe(release)
    expect(releases().pinned()).toBe("v0.1")
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(existsSync(join(repo, "checked"))).toBe(false)
  })

  it("installs an existing tag as it was tagged, not the repo's current HEAD", () => {
    git(repo, "tag", "v0.1")
    commit("two")

    const { tagged, dir: release } = releases().release("v0.1")

    expect(tagged).toBe(false)
    expect(readFileSync(join(release, "version.txt"), "utf8")).toBe("one")
    expect(readFileSync(join(repo, "version.txt"), "utf8")).toBe("two")
  })

  it("keeps the earlier release pinned when a new one fails its checks, and removes the failed one", () => {
    releases().release("v0.1")
    commit("two")

    expect(() => releases([["node", "-e", "console.error('tests red'); process.exit(1)"]]).release("v0.2")).toThrow(/tests red/)
    expect(existsSync(join(home, "releases", "v0.2"))).toBe(false)
    expect(releases().pinned()).toBe("v0.1")
  })

  it("re-pins an installed release without reinstalling it", () => {
    releases().release("v0.1")
    commit("two")
    releases().release("v0.2")

    releases([["false"]]).release("v0.1")

    expect(releases().pinned()).toBe("v0.1")
  })

  it("refuses to tag a repo with uncommitted changes, or a tag that isn't a version", () => {
    writeFileSync(join(repo, "version.txt"), "draft")

    expect(() => releases().release("v0.1")).toThrow(/uncommitted changes/)
    expect(() => releases().release("latest")).toThrow(/not a release tag/)
    expect(git(repo, "tag", "--list")).toBe("")
  })

  it("writes a launcher that runs the pinned release against the repo it was cut from", () => {
    const r = releases()
    r.release("v0.1")
    // Stands in for pnpm: reports its arguments and the environment the launcher set.
    const bin = join(dir, "bin")
    mkdirSync(bin)
    writeFileSync(join(bin, "pnpm"), '#!/bin/sh\necho "$@"\necho "$FL0_REPO|$FL0_DB|$INIT_CWD"\n')
    chmodSync(join(bin, "pnpm"), 0o755)
    const elsewhere = join(dir, "elsewhere")
    mkdirSync(elsewhere)

    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: dir }
    const out = execFileSync(r.launcher, ["run", "bug-to-pr", "issue.key=FL0-14"], { cwd: elsewhere, env, encoding: "utf8" })

    expect(out.trim().split("\n")).toEqual([
      `--silent --dir ${join(home, "current")} fl0 run bug-to-pr issue.key=FL0-14`,
      `${repo}|${join(home, "fl0.db")}|${elsewhere}`,
    ])
  })
})
