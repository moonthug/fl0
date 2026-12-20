import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { GitHubReleases, githubSlug, Releases, type ReleaseSource, toolPaths } from "./releases.ts"

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()

// Writes the marker into the folder it runs in, so a test can see where the install ran.
const markInstall = ["node", "-e", "require('fs').writeFileSync('installed', process.cwd())"]

// Packs a tag as the release workflow does: the tree at the tag, plus a release.json naming its commit.
function pack(repo: string, tag: string, file: string, manifest = { tag, sha: git(repo, "rev-parse", `${tag}^{commit}`) }) {
  const stage = mkdtempSync(join(tmpdir(), "fl0-pack-"))
  execFileSync("sh", ["-c", 'git -C "$1" archive "$2" | tar -x -C "$3"', "sh", repo, tag, stage])
  writeFileSync(join(stage, "release.json"), JSON.stringify(manifest))
  execFileSync("tar", ["-czf", file, "-C", stage, "."])
  rmSync(stage, { recursive: true, force: true })
}

// GitHub as far as `fl0 release` sees it: tags of the temp repo, which of their commits passed ci, and each tag's archive.
class FakeGitHub implements ReleaseSource {
  readonly passed = new Set<string>()
  readonly downloads: string[] = []
  newest?: string
  forged?: string

  constructor(private readonly repo: string) {}

  publish(tag: string, { ci = true } = {}) {
    git(this.repo, "tag", "--annotate", "--message", `fl0 ${tag}`, tag)
    if (ci) this.passed.add(git(this.repo, "rev-parse", `${tag}^{commit}`))
    this.newest = tag
  }

  async latest() {
    if (!this.newest) throw new Error("no releases")

    return this.newest
  }

  async commit(tag: string) {
    return git(this.repo, "rev-parse", `${tag}^{commit}`)
  }

  async ciPassed(sha: string) {
    return this.passed.has(sha)
  }

  async download(tag: string, file: string) {
    this.downloads.push(tag)
    pack(this.repo, tag, file, this.forged ? { tag, sha: this.forged } : undefined)
  }
}

// These run real git, tar and child processes, which take more than the default timeout on a busy machine.
describe("Releases", { timeout: 60_000 }, () => {
  let dir: string, repo: string, home: string, github: FakeGitHub

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fl0-releases-")))
    repo = join(dir, "fl0")
    home = join(dir, "home")
    execFileSync("git", ["init", "-q", "-b", "main", repo])
    for (const [key, value] of [["user.name", "fl0 test"], ["user.email", "test@example.invalid"]]) {
      git(repo, "config", key!, value!)
    }
    github = new FakeGitHub(repo)
    commit("one")
    github.publish("v0.1")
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
  const releases = (install: string[][] = [markInstall], tools = { pnpm: pnpm(), node, gh: gh() }) => new Releases({ home, repo, source: github, install, ...tools })

  // Stands in for pnpm at the given path.
  function fakePnpm(file: string, script: string) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, script)
    chmodSync(file, 0o755)
  }

  it("downloads the newest release, runs only the install in its own folder and pins it", async () => {
    commit("two")
    github.publish("v0.2")

    const { tag, dir: release, downloaded } = await releases().release()

    expect(tag).toBe("v0.2")
    expect(downloaded).toBe(true)
    expect(release).toBe(join(home, "releases", "v0.2"))
    expect(readFileSync(join(release, "version.txt"), "utf8")).toBe("two")
    expect(readFileSync(join(release, "installed"), "utf8")).toBe(release)
    expect(JSON.parse(readFileSync(join(release, "release.json"), "utf8")).sha).toBe(git(repo, "rev-parse", "v0.2^{commit}"))
    expect(releases().pinned()).toBe("v0.2")
    // Nothing is left over: no archive, and no mark of an install under way.
    expect(readdirSync(join(home, "releases"))).toEqual(["v0.2"])
    expect(existsSync(join(release, "fl0-v0.2.tar.gz"))).toBe(false)
    expect(existsSync(join(release, ".installing"))).toBe(false)
  })

  it("installs again a release whose install was cut short", async () => {
    mkdirSync(join(home, "releases", "v0.1"), { recursive: true })
    writeFileSync(join(home, "releases", "v0.1", ".installing"), "")

    const { downloaded, dir: release } = await releases().release("v0.1")

    expect(downloaded).toBe(true)
    expect(readFileSync(join(release, "version.txt"), "utf8")).toBe("one")
  })

  it("installs a named release as it was built, not the newest", async () => {
    commit("two")
    github.publish("v0.2")

    const { tag, dir: release } = await releases().release("v0.1")

    expect(tag).toBe("v0.1")
    expect(readFileSync(join(release, "version.txt"), "utf8")).toBe("one")
    expect(releases().pinned()).toBe("v0.1")
  })

  it("refuses a release whose ci didn't pass, and keeps the earlier one pinned", async () => {
    await releases().release("v0.1")
    commit("two")
    github.publish("v0.2", { ci: false })

    await expect(releases().release()).rejects.toThrow(/v0.2 .* has no passing ci check/)
    expect(github.downloads).toEqual(["v0.1"])
    expect(existsSync(join(home, "releases", "v0.2"))).toBe(false)
    expect(releases().pinned()).toBe("v0.1")
  })

  it("removes a release whose install fails, and keeps the earlier one pinned", async () => {
    await releases().release("v0.1")
    commit("two")
    github.publish("v0.2")

    await expect(releases([["node", "-e", "console.error('no compiler'); process.exit(1)"]]).release()).rejects.toThrow(/no compiler/)
    expect(readdirSync(join(home, "releases"))).toEqual(["v0.1"])
    expect(releases().pinned()).toBe("v0.1")
  })

  it("refuses a build that isn't of the tag's commit", async () => {
    github.forged = "0".repeat(40)

    await expect(releases().release("v0.1")).rejects.toThrow(/is of 0{40}, not [0-9a-f]{40}/)
    expect(releases().pinned()).toBeUndefined()
  })

  it("re-pins an installed release without asking GitHub, so a rollback works offline", async () => {
    await releases().release("v0.1")
    commit("two")
    github.publish("v0.2")
    await releases().release()
    github.passed.clear()

    const { downloaded } = await releases([["false"]]).release("v0.1")

    expect(downloaded).toBe(false)
    expect(github.downloads).toEqual(["v0.1", "v0.2"])
    expect(releases().pinned()).toBe("v0.1")
  })

  it("refuses a tag that isn't a version", async () => {
    await expect(releases().release("latest")).rejects.toThrow(/not a release tag/)
    github.newest = "nightly"
    await expect(releases().release()).rejects.toThrow(/"nightly" is not a release tag/)
    expect(existsSync(join(home, "releases"))).toBe(false)
  })

  it("installs a real pnpm workspace with the recorded pnpm by default", async () => {
    // The default install is `<pnpm> install --frozen-lockfile`; a fake pnpm records how it was called.
    fakePnpm(pnpm(), '#!/bin/sh\necho "$@" > pnpm-args\n')

    const { dir: release } = await new Releases({ home, repo, source: github, pnpm: pnpm(), node, gh: gh() }).release("v0.1")

    expect(readFileSync(join(release, "pnpm-args"), "utf8").trim()).toBe("install --frozen-lockfile")
  })

  it("writes a launcher that runs the pinned release against the repo it was installed from, without the caller's PATH", async () => {
    const r = releases()
    await r.release("v0.1")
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
    const vars = async (cwd: string, args: string[] = ["runs"], env: Record<string, string> = {}) => {
      const r = releases()
      if (!r.pinned()) await r.release("v0.1")
      fakePnpm(pnpm(), '#!/bin/sh\necho "$FL0_REPO|$FL0_DB|$FL0_FLOWS|$FL0_WORKTREES"\n')

      return execFileSync(r.launcher, args, { cwd, env: { HOME: dir, ...env }, encoding: "utf8" }).trim()
    }
    const setUp = (folder: string) => {
      mkdirSync(join(folder, ".fl0"), { recursive: true })
      writeFileSync(join(folder, ".fl0/server.json"), "{}")

      return folder
    }
    it("works on that folder, from anywhere inside it, and leaves its database, Flows and worktrees to it", async () => {
      const project = setUp(join(dir, "my project"))
      mkdirSync(join(project, "src/lib"), { recursive: true })

      expect(await vars(project)).toBe(`${project}|||`)
      expect(await vars(join(project, "src/lib"))).toBe(`${project}|||`)
    })

    it("treats the repo fl0 is built in like any other folder", async () => {
      setUp(repo)

      expect(await vars(repo)).toBe(`${repo}|||`)
    })

    it("leaves a folder with a fl0.yaml to say where its things are", async () => {
      const project = setUp(join(dir, "configured"))
      writeFileSync(join(project, "fl0.yaml"), "db: .fl0/fl0.sqlite\n")
      mkdirSync(join(project, "src"))

      expect(await vars(join(project, "src"))).toBe("|||")
    })

    it("stops looking upward at a git worktree's top, so a Run's worktree is never taken for the folder around it", async () => {
      const project = setUp(join(dir, "outer"))
      writeFileSync(join(project, "fl0.yaml"), "")
      const worktree = join(project, ".fl0/worktrees/run-1")
      mkdirSync(join(worktree, "src"), { recursive: true })
      writeFileSync(join(worktree, ".git"), "gitdir: elsewhere\n")

      expect(await vars(join(worktree, "src"))).toBe(`${worktree}|||`)
    })

    it("installs a release for the repo it was installed from, and lets FL0_REPO win", async () => {
      const project = setUp(join(dir, "project"))

      expect(await vars(project, ["release"])).toBe(`${repo}|||`)
      expect(await vars(project, ["runs"], { FL0_REPO: "/elsewhere" })).toBe("/elsewhere|||")
    })

    it("never points a Run at fl0's own folder", async () => {
      await releases().release("v0.1")
      const script = readFileSync(join(home, "bin/fl0"), "utf8")

      expect(script).not.toMatch(/FL0_DB|FL0_FLOWS|FL0_WORKTREES|fl0\.db/)
    })
  })

  it("puts node's folder on PATH, so a pnpm that is a node script runs without the caller's PATH", async () => {
    const r = releases()
    await r.release("v0.1")
    fakePnpm(pnpm(), "#!/usr/bin/env node\nconsole.log(process.argv.slice(2).join(' '))\n")

    const out = execFileSync(r.launcher, ["validate"], { cwd: dir, env: { HOME: dir }, encoding: "utf8" })

    expect(out.trim()).toBe(`--silent --dir ${join(home, "current")} fl0 validate`)
  })

  it("puts gh's folder on PATH, so the GitHub Adapter finds a gh the caller's PATH lacks", async () => {
    const r = releases()
    await r.release("v0.1")
    fakePnpm(gh(), "#!/bin/sh\necho gh ran\n")
    fakePnpm(pnpm(), '#!/bin/sh\necho "$PATH"\ngh\n')

    const out = execFileSync(r.launcher, ["validate"], { cwd: dir, env: { HOME: dir }, encoding: "utf8" })
    const [path, ran] = out.trim().split("\n")

    expect(path!.split(":").slice(0, 3)).toEqual([dirname(node), dirname(pnpm()), dirname(gh())])
    expect(ran).toBe("gh ran")
  })

  it("sets USER and LOGNAME from id -un when they are missing, so Claude Code finds its login", async () => {
    const r = releases()
    await r.release("v0.1")
    fakePnpm(pnpm(), '#!/bin/sh\necho "$USER|$LOGNAME"\n')
    const me = execFileSync("id", ["-un"], { encoding: "utf8" }).trim()

    const bare = execFileSync(r.launcher, [], { cwd: dir, env: { HOME: dir }, encoding: "utf8" })
    const given = execFileSync(r.launcher, [], { cwd: dir, env: { HOME: dir, USER: "someone", LOGNAME: "other" }, encoding: "utf8" })

    expect(bare.trim()).toBe(`${me}|${me}`)
    expect(given.trim()).toBe("someone|other")
  })

  it("passes the GitHub account and App settings through to fl0", async () => {
    const r = releases()
    await r.release("v0.1")
    fakePnpm(pnpm(), '#!/bin/sh\necho "$FL0_GITHUB_ACCOUNT|$FL0_GITHUB_APP_ID|$FL0_GITHUB_APP_KEY|$FL0_GITHUB_APP_INSTALLATION"\n')
    const env = { HOME: dir, FL0_GITHUB_ACCOUNT: "someone", FL0_GITHUB_APP_ID: "42", FL0_GITHUB_APP_KEY: "/keys/app.pem", FL0_GITHUB_APP_INSTALLATION: "7" }

    const out = execFileSync(r.launcher, [], { cwd: dir, env, encoding: "utf8" })

    expect(out.trim()).toBe("someone|42|/keys/app.pem|7")
  })

  it("quotes recorded paths that hold a space or a quote", async () => {
    const odd = join(dir, "tools it's got", "pnpm")
    const oddGh = join(dir, "gh it's got", "gh")
    const r = releases([markInstall], { pnpm: odd, node, gh: oddGh })
    await r.release("v0.1")
    fakePnpm(odd, '#!/bin/sh\necho "$@"\necho "$PATH"\n')

    const out = execFileSync(r.launcher, ["validate"], { cwd: dir, env: { HOME: dir }, encoding: "utf8" })
    const [args, path] = out.trim().split("\n")

    expect(args).toBe(`--silent --dir ${join(home, "current")} fl0 validate`)
    expect(path!.split(":")[1]).toBe(dirname(odd))
    expect(path!.split(":")[2]).toBe(dirname(oddGh))
  })
})

describe("GitHubReleases", () => {
  let server: Server, api: string, archive: string
  const sha = "a".repeat(40)
  let checks: { conclusion: string | null; started_at: string }[]

  beforeEach(async () => {
    archive = join(mkdtempSync(join(tmpdir(), "fl0-gh-")), "archive")
    checks = []
    server = createServer((req, res) => {
      const json = (body: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body))
      const url = req.url ?? ""
      if (url === "/repos/o/fl0/releases/latest") return json({ tag_name: "v0.40" })
      if (url === "/repos/o/fl0/commits/v0.40") return json({ sha })
      if (url === `/repos/o/fl0/commits/${sha}/check-runs?check_name=ci`) return json({ check_runs: checks })
      if (url === "/repos/o/fl0/releases/tags/v0.40") return json({ assets: [{ name: "notes.txt", browser_download_url: `${api}/nope` }, { name: "fl0-v0.40.tar.gz", browser_download_url: `${api}/asset` }] })
      if (url === "/repos/o/fl0/releases/tags/v0.39") return json({ assets: [] })
      if (url === "/asset") return res.writeHead(200).end("the build")
      res.writeHead(404).end()
    })
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done))
    const address = server.address()
    api = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`
  })

  afterEach(() => {
    server.close()
    rmSync(dirname(archive), { recursive: true, force: true })
  })

  it("reads the newest release, its commit, and downloads its build archive", async () => {
    const source = new GitHubReleases("o/fl0", api)

    expect(await source.latest()).toBe("v0.40")
    expect(await source.commit("v0.40")).toBe(sha)
    await source.download("v0.40", archive)
    expect(readFileSync(archive, "utf8")).toBe("the build")
  })

  it("says which release has no build attached, and what GitHub answered", async () => {
    const source = new GitHubReleases("o/fl0", api)

    await expect(source.download("v0.39", archive)).rejects.toThrow(/v0.39 has no fl0-v0.39.tar.gz attached/)
    await expect(source.commit("v9.9")).rejects.toThrow("o/fl0 has no tag v9.9 on GitHub")
    await expect(source.ciPassed("b".repeat(40))).rejects.toThrow(/GitHub answered 404 for o\/fl0 commits\/b{40}\/check-runs$/)
  })

  it("passes ci only when the newest ci check on the commit succeeded", async () => {
    const source = new GitHubReleases("o/fl0", api)

    expect(await source.ciPassed(sha)).toBe(false)
    checks = [{ conclusion: "failure", started_at: "2026-12-20T10:00:00Z" }, { conclusion: "success", started_at: "2026-12-20T11:00:00Z" }]
    expect(await source.ciPassed(sha)).toBe(true)
    checks = [{ conclusion: "success", started_at: "2026-12-20T10:00:00Z" }, { conclusion: null, started_at: "2026-12-20T11:00:00Z" }]
    expect(await source.ciPassed(sha)).toBe(false)
  })

  it("takes the repo from FL0_RELEASE_REPO, or the GitHub origin of the repo it was installed from", () => {
    const repo = mkdtempSync(join(tmpdir(), "fl0-origin-"))
    execFileSync("git", ["init", "-q", repo])

    expect(GitHubReleases.forRepo(repo, { FL0_RELEASE_REPO: "someone/fork" }).slug).toBe("someone/fork")
    expect(() => GitHubReleases.forRepo(repo, {})).toThrow(/has no GitHub origin; set FL0_RELEASE_REPO/)
    git(repo, "remote", "add", "origin", "git@github.com:owner/project.git")
    expect(GitHubReleases.forRepo(repo, {}).slug).toBe("owner/project")
    rmSync(repo, { recursive: true, force: true })
  })
})

describe("githubSlug", () => {
  it("reads owner/name from https and ssh remotes, and nothing from others", () => {
    expect(githubSlug("https://github.com/owner/project.git")).toBe("owner/project")
    expect(githubSlug("https://github.com/owner/project")).toBe("owner/project")
    expect(githubSlug("git@github.com:owner/my.project.git\n")).toBe("owner/my.project")
    expect(githubSlug("https://gitlab.com/owner/project.git")).toBeUndefined()
    expect(githubSlug("")).toBeUndefined()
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
