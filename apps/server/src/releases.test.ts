import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Releases, toolPaths } from "./releases.ts"

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()

// Writes the marker into the folder it runs in, so a test can see where checks ran.
const markCheck = ["node", "-e", "require('fs').writeFileSync('checked', process.cwd())"]

// These run real git and child processes, which take more than the default timeout on a busy machine.
describe("Releases", { timeout: 60_000 }, () => {
  let dir: string, repo: string, home: string

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fl0-releases-")))
    repo = join(dir, "fl0")
    home = join(dir, "home")
    execFileSync("git", ["init", "-q", "-b", "main", repo])
    for (const [key, value] of [["user.name", "fl0 test"], ["user.email", "test@example.invalid"]]) {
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

  const pnpm = () => join(dir, "bin", "pnpm")
  const node = process.execPath
  // A folder the caller's PATH never has, as /opt/homebrew/bin under `env -i`.
  const gh = () => join(dir, "homebrew", "bin", "gh")
  const releases = (checks: string[][] = [markCheck], tools = { pnpm: pnpm(), node, gh: gh() }) => new Releases({ home, repo, checks, ...tools })

  // Stands in for pnpm at the given path.
  function fakePnpm(file: string, script: string) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, script)
    chmodSync(file, 0o755)
  }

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

  it("writes a launcher that runs the pinned release against the repo it was cut from, without the caller's PATH", () => {
    const r = releases()
    r.release("v0.1")
    // Reports its arguments and the environment the launcher set.
    fakePnpm(pnpm(), '#!/bin/sh\necho "$@"\necho "$FL0_REPO|$FL0_DB|$FL0_CWD"\necho "$PATH"\n')
    const elsewhere = join(dir, "elsewhere")
    mkdirSync(elsewhere)

    // No PATH, as under `env -i`.
    const out = execFileSync(r.launcher, ["run", "bug-to-pr", "issue.key=FL0-14"], { cwd: elsewhere, env: { HOME: dir }, encoding: "utf8" })
    const [args, vars, path] = out.trim().split("\n")

    expect(args).toBe(`--silent --dir ${join(home, "current")} fl0 run bug-to-pr issue.key=FL0-14`)
    // No folder of its own up from here, so this one is the folder; the launcher never names a database.
    expect(vars).toBe(`${elsewhere}||${elsewhere}`)
    // The shell may fill in its own default PATH after these, so only the front is fixed.
    expect(path!.split(":").slice(0, 2)).toEqual([dirname(node), dirname(pnpm())])
  })

  describe("in a folder fl0 up has set up", () => {
    const vars = (cwd: string, args: string[] = ["runs"], env: Record<string, string> = {}) => {
      const r = releases()
      if (!r.pinned()) r.release("v0.1")
      fakePnpm(pnpm(), '#!/bin/sh\necho "$FL0_REPO|$FL0_DB|$FL0_FLOWS|$FL0_WORKTREES"\n')

      return execFileSync(r.launcher, args, { cwd, env: { HOME: dir, ...env }, encoding: "utf8" }).trim()
    }
    const setUp = (folder: string) => {
      mkdirSync(join(folder, ".fl0"), { recursive: true })
      writeFileSync(join(folder, ".fl0/server.json"), "{}")

      return folder
    }
    it("works on that folder, from anywhere inside it, and leaves its database, Flows and worktrees to it", () => {
      const project = setUp(join(dir, "my project"))
      mkdirSync(join(project, "src/lib"), { recursive: true })

      expect(vars(project)).toBe(`${project}|||`)
      expect(vars(join(project, "src/lib"))).toBe(`${project}|||`)
    })

    it("treats the repo fl0 is built in like any other folder", () => {
      // Released first: a release refuses a repo with uncommitted files.
      releases().release("v0.1")
      setUp(repo)

      expect(vars(repo)).toBe(`${repo}|||`)
    })

    it("leaves a folder with a fl0.yaml to say where its things are", () => {
      const project = setUp(join(dir, "configured"))
      writeFileSync(join(project, "fl0.yaml"), "db: .fl0/fl0.sqlite\n")
      mkdirSync(join(project, "src"))

      expect(vars(join(project, "src"))).toBe("|||")
    })

    it("stops looking upward at a git worktree's top, so a Run's worktree is never taken for the folder around it", () => {
      const project = setUp(join(dir, "outer"))
      writeFileSync(join(project, "fl0.yaml"), "")
      const worktree = join(project, ".fl0/worktrees/run-1")
      mkdirSync(join(worktree, "src"), { recursive: true })
      writeFileSync(join(worktree, ".git"), "gitdir: elsewhere\n")

      expect(vars(join(worktree, "src"))).toBe(`${worktree}|||`)
    })

    it("cuts a release from the repo it was cut from, and lets FL0_REPO win", () => {
      const project = setUp(join(dir, "project"))

      expect(vars(project, ["release"])).toBe(`${repo}|||`)
      expect(vars(project, ["runs"], { FL0_REPO: "/elsewhere" })).toBe("/elsewhere|||")
    })

    it("never points a Run at fl0's own folder", () => {
      releases().release("v0.1")
      const script = readFileSync(join(home, "bin/fl0"), "utf8")

      expect(script).not.toMatch(/FL0_DB|FL0_FLOWS|FL0_WORKTREES|fl0\.db/)
    })
  })

  it("puts node's folder on PATH, so a pnpm that is a node script runs without the caller's PATH", () => {
    const r = releases()
    r.release("v0.1")
    fakePnpm(pnpm(), "#!/usr/bin/env node\nconsole.log(process.argv.slice(2).join(' '))\n")

    const out = execFileSync(r.launcher, ["validate"], { cwd: dir, env: { HOME: dir }, encoding: "utf8" })

    expect(out.trim()).toBe(`--silent --dir ${join(home, "current")} fl0 validate`)
  })

  it("puts gh's folder on PATH, so the GitHub Adapter finds a gh the caller's PATH lacks", () => {
    const r = releases()
    r.release("v0.1")
    fakePnpm(gh(), "#!/bin/sh\necho gh ran\n")
    fakePnpm(pnpm(), '#!/bin/sh\necho "$PATH"\ngh\n')

    const out = execFileSync(r.launcher, ["validate"], { cwd: dir, env: { HOME: dir }, encoding: "utf8" })
    const [path, ran] = out.trim().split("\n")

    expect(path!.split(":").slice(0, 3)).toEqual([dirname(node), dirname(pnpm()), dirname(gh())])
    expect(ran).toBe("gh ran")
  })

  it("sets USER and LOGNAME from id -un when they are missing, so Claude Code finds its login", () => {
    const r = releases()
    r.release("v0.1")
    fakePnpm(pnpm(), '#!/bin/sh\necho "$USER|$LOGNAME"\n')
    const me = execFileSync("id", ["-un"], { encoding: "utf8" }).trim()

    const bare = execFileSync(r.launcher, [], { cwd: dir, env: { HOME: dir }, encoding: "utf8" })
    const given = execFileSync(r.launcher, [], { cwd: dir, env: { HOME: dir, USER: "someone", LOGNAME: "other" }, encoding: "utf8" })

    expect(bare.trim()).toBe(`${me}|${me}`)
    expect(given.trim()).toBe("someone|other")
  })

  it("passes the GitHub account and App settings through to fl0", () => {
    const r = releases()
    r.release("v0.1")
    fakePnpm(pnpm(), '#!/bin/sh\necho "$FL0_GITHUB_ACCOUNT|$FL0_GITHUB_APP_ID|$FL0_GITHUB_APP_KEY|$FL0_GITHUB_APP_INSTALLATION"\n')
    const env = { HOME: dir, FL0_GITHUB_ACCOUNT: "someone", FL0_GITHUB_APP_ID: "42", FL0_GITHUB_APP_KEY: "/keys/app.pem", FL0_GITHUB_APP_INSTALLATION: "7" }

    const out = execFileSync(r.launcher, [], { cwd: dir, env, encoding: "utf8" })

    expect(out.trim()).toBe("someone|42|/keys/app.pem|7")
  })

  it("quotes recorded paths that hold a space or a quote", () => {
    const odd = join(dir, "tools it's got", "pnpm")
    const oddGh = join(dir, "gh it's got", "gh")
    const r = releases([markCheck], { pnpm: odd, node, gh: oddGh })
    r.release("v0.1")
    fakePnpm(odd, '#!/bin/sh\necho "$@"\necho "$PATH"\n')

    const out = execFileSync(r.launcher, ["validate"], { cwd: dir, env: { HOME: dir }, encoding: "utf8" })
    const [args, path] = out.trim().split("\n")

    expect(args).toBe(`--silent --dir ${join(home, "current")} fl0 validate`)
    expect(path!.split(":")[1]).toBe(dirname(odd))
    expect(path!.split(":")[2]).toBe(dirname(oddGh))
  })
})

describe("toolPaths", () => {
  let dir: string

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fl0-tools-")))
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function executable(file: string) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, "#!/bin/sh\n")
    chmodSync(file, 0o755)
  }

  it("records this node and the first executable pnpm and gh on PATH as absolute paths", () => {
    mkdirSync(join(dir, "a"))
    writeFileSync(join(dir, "a", "pnpm"), "not executable")
    writeFileSync(join(dir, "a", "gh"), "not executable")
    executable(join(dir, "b", "pnpm"))
    executable(join(dir, "c", "gh"))

    const tools = toolPaths({ PATH: `${join(dir, "missing")}:${join(dir, "a")}:${join(dir, "b")}:${join(dir, "c")}` })

    expect(tools).toEqual({ node: process.execPath, pnpm: join(dir, "b", "pnpm"), gh: join(dir, "c", "gh") })
  })

  it("throws when PATH has no pnpm", () => {
    executable(join(dir, "gh"))

    expect(() => toolPaths({ PATH: dir })).toThrow(/pnpm/)
    expect(() => toolPaths({})).toThrow(/pnpm/)
  })

  it("throws when PATH has no gh", () => {
    executable(join(dir, "pnpm"))

    expect(() => toolPaths({ PATH: dir })).toThrow(/no executable gh on PATH/)
  })
})
