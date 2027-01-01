import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Engine } from "../engine.ts"
import { MemoryEventLog, type Stamped } from "../events.ts"
import { basicExecutors } from "../executors/basic.ts"
import { FlowWorkspaces, SharedFolder } from "../workspaces.ts"
import { GitWorktrees, type GitWorktreesOptions, REMOVING, slugBranch } from "./git-worktrees.ts"
import { workspaceNote } from "./note.ts"

const at = { x: 0, y: 0 }
const sh = (script: string) => ["sh", "-c", script]
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()

const commit = `echo '{{trigger.issue.key}}' > ticket.txt && git add ticket.txt && git commit -qm work`
const push = "git push -q origin HEAD"
const report = "pwd && git branch --show-current && echo 'branch={{run.branch}}'"

function flow(script: string, workspace: unknown = { type: "worktree", branch: "fl0/{{trigger.issue.key}}" }) {
  return Flow.parse({
    id: "test", name: "Test", version: 1, policy: { budgetUsd: 1 }, workspace,
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
      { id: "work", type: "script", label: "Work", cmd: sh(script), ...at },
    ],
    edges: [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }],
  })
}

const ticket = (key: string) => ({ issue: { key } })

// A main checkout on `main` with a bare remote, both in a fresh temp folder; never a real checkout.
function tempRepo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "fl0-worktrees-")))
  const [repo, remote, root] = ["repo", "remote.git", "worktrees"].map(name => join(dir, name)) as [string, string, string]

  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote])
  execFileSync("git", ["init", "-q", "-b", "main", repo])
  for (const [key, value] of [["user.name", "fl0 test"], ["user.email", "test@example.invalid"]]) {
    git(repo, "config", key!, value!)
  }
  writeFileSync(join(repo, "README.md"), "temp repo\n")
  writeFileSync(join(repo, ".gitignore"), "installed\n")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "init")
  git(repo, "remote", "add", "origin", remote)
  git(repo, "push", "-q", "origin", "main")

  return { dir, repo, remote, root }
}

// Each test drives real git and a whole run, which takes well over vitest's 5s default on a busy machine.
const GIT_TIMEOUT = 60_000

describe("GitWorktrees", { timeout: GIT_TIMEOUT }, () => {
  let dir: string, repo: string, remote: string, root: string
  let log: MemoryEventLog

  // Setup and cleanup run real git commands too, which outlast the 10s hook default on a loaded machine.
  beforeEach(() => {
    ({ dir, repo, remote, root } = tempRepo())
    log = new MemoryEventLog()
  }, GIT_TIMEOUT)

  afterEach(() => rmSync(dir, { recursive: true, force: true }), GIT_TIMEOUT)

  const engine = (options: Partial<GitWorktreesOptions> = {}) =>
    new Engine({ log, executors: basicExecutors, workspaces: new GitWorktrees({ repo, root, install: false, ...options }) })

  const ofKind = <K extends Stamped["kind"]>(runId: string, kind: K) =>
    log.read(runId).filter((e): e is Extract<Stamped, { kind: K }> => e.kind === kind)
  const opened = (runId: string) => ofKind(runId, "workspace.opened")[0]!.workspace
  const stdout = (runId: string) => (ofKind(runId, "node.finished").find(e => e.nodeId === "work")?.output as { stdout: string }).stdout
  const worktrees = () => git(repo, "worktree", "list", "--porcelain").split("\n").filter(l => l.startsWith("worktree "))

  function expectMainCheckoutUntouched() {
    expect(git(repo, "status", "--porcelain")).toBe("")
    expect(git(repo, "branch", "--show-current")).toBe("main")
    expect(existsSync(join(repo, "ticket.txt"))).toBe(false)
  }

  it("gives two runs on the same repo their own worktree and branch, and removes both once pushed", async () => {
    const e = engine()
    const f = flow(`${commit} && ${push} && ${report}`)
    const [a, b] = [e.start(f, ticket("FL0-14")), e.start(f, ticket("FL0-15"))]

    const outcomes = await Promise.all([e.run(a), e.run(b)])

    expect(outcomes.map(o => o.status)).toEqual(["succeeded", "succeeded"])
    const [wa, wb] = [opened(a), opened(b)]
    expect(wa).toMatchObject({ type: "worktree", branch: "fl0/fl0-14" })
    expect(wb).toMatchObject({ type: "worktree", branch: "fl0/fl0-15" })
    expect(wa.path).not.toBe(wb.path)
    expect(stdout(a)).toBe(`${wa.path}\nfl0/fl0-14\nbranch=fl0/fl0-14`)
    expect(stdout(b)).toBe(`${wb.path}\nfl0/fl0-15\nbranch=fl0/fl0-15`)

    expect(git(remote, "show", "fl0/fl0-14:ticket.txt")).toBe("FL0-14")
    expect(git(remote, "show", "fl0/fl0-15:ticket.txt")).toBe("FL0-15")
    expectMainCheckoutUntouched()

    expect(ofKind(a, "workspace.removed")).toHaveLength(1)
    expect(ofKind(b, "workspace.removed")).toHaveLength(1)
    expect([existsSync(wa.path), existsSync(wb.path)]).toEqual([false, false])
    expect(worktrees()).toEqual([`worktree ${repo}`])
  })

  it("removes the worktree of a run that made no commits", async () => {
    const e = engine()
    const runId = e.start(flow("true"), ticket("FL0-1"))

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(ofKind(runId, "workspace.removed")).toHaveLength(1)
    expect(worktrees()).toEqual([`worktree ${repo}`])
  })

  it("keeps the worktree of a run whose commits were never pushed, and reports it on the run", async () => {
    const e = engine()
    const runId = e.start(flow(commit), ticket("FL0-2"))

    expect((await e.run(runId)).status).toBe("succeeded")
    const { path } = opened(runId)
    expect(ofKind(runId, "workspace.kept")).toMatchObject([{ path, reason: expect.stringContaining("1 commit(s) on fl0/fl0-2 not pushed") }])
    expect(existsSync(join(path, "ticket.txt"))).toBe(true)
    expectMainCheckoutUntouched()
  })

  it("keeps the worktree of a run that left uncommitted changes, even when it failed", async () => {
    const e = engine()
    const runId = e.start(flow("echo draft > notes.txt && exit 1"), ticket("FL0-3"))

    expect((await e.run(runId)).status).toBe("failed")
    expect(ofKind(runId, "workspace.kept")).toMatchObject([{ reason: expect.stringContaining("uncommitted changes") }])
    expect(existsSync(join(opened(runId).path, "notes.txt"))).toBe(true)
  })

  it("installs dependencies before the first node runs", async () => {
    const e = engine({ install: sh("touch installed") })
    const runId = e.start(flow("test -f installed"), ticket("FL0-4"))

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(ofKind(runId, "workspace.removed")).toHaveLength(1)
  })

  it("fails the run and leaves nothing behind when the install fails", async () => {
    const e = engine({ install: sh("echo no network >&2; exit 1") })
    const runId = e.start(flow("true"), ticket("FL0-5"))

    expect(await e.run(runId)).toMatchObject({ status: "failed", reason: expect.stringContaining("no network") })
    expect(worktrees()).toEqual([`worktree ${repo}`])
    expect(git(repo, "branch", "--list", "fl0/fl0-5")).toBe("")
  })

  it("fails a second run on a branch another run is working", async () => {
    const e = engine()
    const go = join(dir, "go")
    // The run that gets the branch holds it until the other has settled, so a slow machine can't let them take turns.
    const f = flow(`while [ ! -f ${go} ]; do sleep 0.05; done`)
    const runs = [e.start(f, ticket("FL0-6")), e.start(f, ticket("FL0-6"))].map(r => e.run(r))

    await Promise.race(runs)
    writeFileSync(go, "")
    const outcomes = await Promise.all(runs)

    expect(outcomes.map(o => o.status).sort()).toEqual(["failed", "succeeded"])
    expect(outcomes.find(o => o.status === "failed")?.reason).toMatch(/no workspace/)
    expect(worktrees()).toEqual([`worktree ${repo}`])
  })

  // A removal cut short leaves git listing the worktree after some or all of its files are gone (FL0-181).
  it.each([
    { damage: "some files gone", marked: true, cut: (path: string) => rmSync(join(path, "README.md")) },
    { damage: "the folder gone", marked: true, cut: (path: string) => rmSync(path, { recursive: true }) },
    { damage: "the folder gone, from before removals were marked", marked: false, cut: (path: string) => rmSync(path, { recursive: true }) },
  ])("finishes removing a worktree whose removal was cut short with $damage, and starts the next run fresh", async ({ marked, cut }) => {
    // The pushed work carries over; a damaged copy would show in git status.
    const f = flow(`test -f work.txt && git status --porcelain && ${report}`)
    const first = await new GitWorktrees({ repo, root, install: false }).open({ runId: "run-one-0000", flow: f, trigger: ticket("FL0-181") })
    commitOn(first.path, "work.txt")
    git(first.path, "push", "-q", "origin", "HEAD")
    // Where close() has got to when git starts deleting files.
    git(repo, "worktree", "unlock", first.path)
    if (marked) git(repo, "worktree", "lock", "--reason", REMOVING, first.path)
    cut(first.path)

    const e = engine()
    const runId = e.start(f, ticket("FL0-181"))

    expect((await e.run(runId)).status).toBe("succeeded")
    const { path } = opened(runId)
    expect(path).not.toBe(first.path)
    expect(stdout(runId)).toBe(`${path}\nfl0/fl0-181\nbranch=fl0/fl0-181`)
    expect(ofKind(runId, "workspace.removed")).toHaveLength(1)
    expect(existsSync(first.path)).toBe(false)
    expect(worktrees()).toEqual([`worktree ${repo}`])
  })

  // Moves the remote's main on, as a merged PR does; runs start from there.
  function commitOnMain(name: string) {
    writeFileSync(join(repo, name), `${name}\n`)
    git(repo, "add", name)
    git(repo, "commit", "-qm", name)
    git(repo, "push", "-q", "origin", "main")
  }

  function commitOn(cwd: string, name: string) {
    writeFileSync(join(cwd, name), `${name}\n`)
    git(cwd, "add", name)
    git(cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", name)

    return git(cwd, "rev-parse", "HEAD")
  }

  const remoteMain = () => git(remote, "rev-parse", "main")

  it("starts a run at the remote's main while the checkout is on another branch", async () => {
    git(repo, "checkout", "-qb", "pr-branch")
    const pr = commitOn(repo, "pr.txt")
    const e = engine()
    const runId = e.start(flow("git rev-parse HEAD && ls"), ticket("FL0-20"))

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(stdout(runId).split("\n")[0]).toBe(remoteMain())
    expect(stdout(runId)).not.toContain("pr.txt")
    expect(git(repo, "rev-list", "--count", `${pr}`, "--not", "fl0/fl0-20")).toBe("1")
    expect(opened(runId)).toMatchObject({ baseRef: "origin/main", baseCommit: remoteMain(), base: remoteMain() })
    expect(opened(runId)).not.toHaveProperty("fetchError")
    expect(git(repo, "branch", "--show-current")).toBe("pr-branch")
  })

  it("starts a run at the remote's tip when the checkout is behind it", async () => {
    const other = join(dir, "other")
    execFileSync("git", ["clone", "-q", remote, other])
    const tip = commitOn(other, "merged.txt")
    git(other, "push", "-q", "origin", "main")
    expect(git(repo, "rev-parse", "HEAD")).not.toBe(tip)
    const e = engine()
    const runId = e.start(flow("git rev-parse HEAD"), ticket("FL0-21"))

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(stdout(runId)).toBe(tip)
    expect(opened(runId)).toMatchObject({ baseRef: "origin/main", baseCommit: tip })
    expectMainCheckoutUntouched()
  })

  it("resets a stale branch whose only extra commit is on another remote branch", async () => {
    git(repo, "checkout", "-qb", "other")
    commitOn(repo, "pr.txt")
    git(repo, "push", "-q", "origin", "other")
    git(repo, "checkout", "-q", "main")
    git(repo, "branch", "fl0/fl0-22", "other")
    const e = engine()
    const runId = e.start(flow("git rev-parse HEAD"), ticket("FL0-22"))

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(stdout(runId)).toBe(remoteMain())
    expect(git(repo, "rev-parse", "fl0/fl0-22")).toBe(remoteMain())
  })

  it("carries on from the branch as pushed when it moved on the remote, as a PR's branch does", async () => {
    const e = engine()
    const first = e.start(flow(`${commit} && ${push}`), ticket("FL0-27"))
    expect((await e.run(first)).status).toBe("succeeded")
    const other = join(dir, "other")
    execFileSync("git", ["clone", "-q", "-b", "fl0/fl0-27", remote, other])
    const tip = commitOn(other, "fix.txt")
    git(other, "push", "-q", "origin", "fl0/fl0-27")
    expect(git(repo, "rev-parse", "fl0/fl0-27")).not.toBe(tip)

    const again = e.start(flow("git rev-parse HEAD"), ticket("FL0-27"))

    expect((await e.run(again)).status).toBe("succeeded")
    expect(stdout(again)).toBe(tip)
    expectMainCheckoutUntouched()
  })

  it("starts from the pushed branch when no local branch exists, as on another machine", async () => {
    const other = join(dir, "other")
    execFileSync("git", ["clone", "-q", remote, other])
    git(other, "checkout", "-qb", "fl0/fl0-28")
    const tip = commitOn(other, "pr.txt")
    git(other, "push", "-q", "origin", "fl0/fl0-28")
    const e = engine()
    const runId = e.start(flow("git rev-parse HEAD"), ticket("FL0-28"))

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(stdout(runId)).toBe(tip)
  })

  it("keeps a local branch with commits the remote lacks, rather than drop them", async () => {
    const e = engine()
    const first = e.start(flow(`${commit} && ${push}`), ticket("FL0-29"))
    expect((await e.run(first)).status).toBe("succeeded")
    const wt = join(dir, "wt-29")
    git(repo, "worktree", "add", "-q", wt, "fl0/fl0-29")
    const ahead = commitOn(wt, "local.txt")
    git(repo, "worktree", "remove", "--force", wt)

    const again = e.start(flow("git rev-parse HEAD"), ticket("FL0-29"))

    expect((await e.run(again)).status).toBe("succeeded")
    expect(stdout(again)).toBe(ahead)
  })

  it("starts from the last fetched origin/main and says so when the fetch fails", async () => {
    const fetched = remoteMain()
    git(repo, "remote", "set-url", "origin", join(dir, "gone.git"))
    commitOn(repo, "local.txt")
    const e = engine()
    const runId = e.start(flow("git rev-parse HEAD"), ticket("FL0-23"))

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(stdout(runId)).toBe(fetched)
    expect(opened(runId)).toMatchObject({ baseRef: "origin/main", baseCommit: fetched, fetchError: expect.stringContaining("gone.git") })
  })

  it("fails the run rather than use the checkout's HEAD when nothing was ever fetched", async () => {
    git(repo, "remote", "set-url", "origin", join(dir, "gone.git"))
    git(repo, "update-ref", "-d", "refs/remotes/origin/main")
    const e = engine()
    const runId = e.start(flow("true"), ticket("FL0-24"))

    expect(await e.run(runId)).toMatchObject({ status: "failed", reason: expect.stringContaining("origin/main") })
    expect(worktrees()).toEqual([`worktree ${repo}`])
  })

  it("starts from the last fetched origin/main and records why when fetchEnv fails", async () => {
    const fetched = remoteMain()
    const other = join(dir, "other")
    execFileSync("git", ["clone", "-q", remote, other])
    commitOn(other, "merged.txt")
    git(other, "push", "-q", "origin", "main")
    const e = engine({ fetchEnv: async () => { throw new Error("github: the App couldn't get a token") } })
    const runId = e.start(flow("git rev-parse HEAD"), ticket("FL0-26"))

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(stdout(runId)).toBe(fetched)
    expect(opened(runId)).toMatchObject({ baseCommit: fetched, fetchError: expect.stringContaining("the App couldn't get a token") })
  })

  it("starts from the last fetched origin/main and says so when the fetch hangs", async () => {
    const fetched = remoteMain()
    const other = join(dir, "other")
    execFileSync("git", ["clone", "-q", remote, other])
    commitOn(other, "newer.txt")
    git(other, "push", "-q", "origin", "main")
    // The local transport runs upload-pack through the shell, so both ls-remote and fetch stall here.
    const fetchEnv = async () => ({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "remote.origin.uploadpack", GIT_CONFIG_VALUE_0: "sleep 30; git-upload-pack" })
    const e = engine({ fetchEnv, fetchTimeoutMs: 500 })
    const f = flow("git rev-parse HEAD")
    const started = performance.now()
    const runs = [e.start(f, ticket("FL0-27")), e.start(f, ticket("FL0-28"))]

    const outcomes = await Promise.all(runs.map(r => e.run(r)))

    expect(outcomes.map(o => o.status)).toEqual(["succeeded", "succeeded"])
    expect(performance.now() - started).toBeLessThan(15_000)
    for (const runId of runs) {
      expect(stdout(runId)).toBe(fetched)
      expect(opened(runId)).toMatchObject({ baseRef: "origin/main", baseCommit: fetched, fetchError: expect.stringContaining("timed out") })
    }
  })

  it("fetches with the env fetchEnv gives for the remote's URL", async () => {
    // The URL only resolves through the insteadOf rule in fetchEnv's env, so the fetch works only if that env reached it.
    const url = "fl0-test-remote:"
    git(repo, "remote", "set-url", "origin", url)
    const other = join(dir, "other")
    execFileSync("git", ["clone", "-q", remote, other])
    const tip = commitOn(other, "merged.txt")
    git(other, "push", "-q", "origin", "main")
    const asked: string[] = []
    const fetchEnv = async (remoteUrl: string) => {
      asked.push(remoteUrl)

      return { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${remote}.insteadOf`, GIT_CONFIG_VALUE_0: url }
    }
    const e = engine({ fetchEnv })
    const runId = e.start(flow("git rev-parse HEAD"), ticket("FL0-25"))

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(asked.length).toBeGreaterThan(0)
    expect(asked.every(u => u === url)).toBe(true)
    expect(stdout(runId)).toBe(tip)
    expect(opened(runId)).not.toHaveProperty("fetchError")
  })

  it.each([
    ["local", false],
    ["pushed", true],
  ])("starts a run reusing an empty %s branch from the current base", async (_, pushed) => {
    git(repo, "branch", "fl0/fl0-7")
    if (pushed) git(repo, "push", "-q", "origin", "fl0/fl0-7")
    commitOnMain("later.txt")
    const e = engine()
    const runId = e.start(flow("git rev-parse HEAD"), ticket("FL0-7"))

    expect((await e.run(runId)).status).toBe("succeeded")
    const main = git(repo, "rev-parse", "main")
    expect(stdout(runId)).toBe(main)
    expect(opened(runId)).toMatchObject({ base: main })
    expectMainCheckoutUntouched()
  })

  it("keeps a reused branch that has pushed commits of its own", async () => {
    const e = engine()
    const first = e.start(flow(`${commit} && ${push}`), ticket("FL0-8"))
    expect((await e.run(first)).status).toBe("succeeded")
    const tip = git(remote, "rev-parse", "fl0/fl0-8")
    commitOnMain("later.txt")

    const second = e.start(flow("cat ticket.txt && git rev-parse HEAD"), ticket("FL0-8"))

    expect((await e.run(second)).status).toBe("succeeded")
    expect(stdout(second)).toBe(`FL0-8\n${tip}`)
    expect(opened(second)).toMatchObject({ base: tip })
  })

  it("moves a reused branch on to its own commits on the remote", async () => {
    git(repo, "branch", "fl0/fl0-10")
    const pushed = git(repo, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "pushed elsewhere")
    git(repo, "push", "-q", "origin", `${pushed}:refs/heads/fl0/fl0-10`)
    git(repo, "fetch", "-q", "origin")
    commitOnMain("later.txt")
    const e = engine()
    const runId = e.start(flow("git rev-parse HEAD"), ticket("FL0-10"))

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(stdout(runId)).toBe(pushed)
    expect(opened(runId)).toMatchObject({ base: pushed })
    expect(git(repo, "rev-parse", "fl0/fl0-10")).toBe(pushed)
  })

  it("keeps a reused branch that has unpushed commits of its own", async () => {
    const e = engine()
    const first = e.start(flow(commit), ticket("FL0-9"))
    expect((await e.run(first)).status).toBe("succeeded")
    git(repo, "worktree", "remove", "--force", opened(first).path)
    const tip = git(repo, "rev-parse", "fl0/fl0-9")
    commitOnMain("later.txt")

    const second = e.start(flow("cat ticket.txt && git rev-parse HEAD"), ticket("FL0-9"))

    expect((await e.run(second)).status).toBe("succeeded")
    expect(stdout(second)).toBe(`FL0-9\n${tip}`)
  })

  it("carries on in the worktree an earlier run kept for its unpushed commits, and removes it once pushed", async () => {
    const e = engine()
    const first = e.start(flow(commit), ticket("FL0-30"))
    expect((await e.run(first)).status).toBe("succeeded")
    const kept = opened(first).path
    const tip = git(repo, "rev-parse", "fl0/fl0-30")

    const second = e.start(flow(`cat ticket.txt && git rev-parse HEAD && ${push}`), ticket("FL0-30"))

    expect(await e.run(second)).toMatchObject({ status: "succeeded" })
    expect(opened(second)).toMatchObject({ path: kept, branch: "fl0/fl0-30", base: tip })
    expect(stdout(second)).toBe(`FL0-30\n${tip}`)
    expect(ofKind(second, "workspace.removed")).toHaveLength(1)
    expect(worktrees()).toEqual([`worktree ${repo}`])
  })

  it.each([
    ["only uncommitted changes", "echo draft > notes.txt"],
    ["pushed commits and uncommitted changes", `${commit} && ${push} && echo draft > notes.txt`],
  ])("carries on in the worktree an earlier run kept with %s", async (_, script) => {
    const e = engine()
    const first = e.start(flow(script), ticket("FL0-31"))
    expect((await e.run(first)).status).toBe("succeeded")

    const second = e.start(flow("cat notes.txt"), ticket("FL0-31"))

    expect(await e.run(second)).toMatchObject({ status: "succeeded" })
    expect(opened(second).path).toBe(opened(first).path)
    expect(stdout(second)).toBe("draft")
  })

  describe("reopening a kept worktree on a base that moved on", () => {
    const APP = { name: "fl0-app[bot]", email: "app@example.invalid" }
    const guarded = Flow.parse({
      id: "test", name: "Test", version: 1, policy: { budgetUsd: 1, protect: ["flows/**"] },
      workspace: { type: "worktree", branch: "fl0/{{trigger.issue.key}}" },
      nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }], edges: [],
    })
    const read = (path: string) => readFileSync(path, "utf8")

    // A first Run that leaves uncommitted work behind, as one stopped mid-build does.
    async function keepWork(write: (path: string) => void, aText = "a\n") {
      mkdirSync(join(repo, "flows"), { recursive: true })
      writeFileSync(join(repo, "flows/x.json"), "old\n")
      writeFileSync(join(repo, "a.txt"), aText)
      git(repo, "add", ".")
      git(repo, "commit", "-qm", "files")
      git(repo, "push", "-q", "origin", "main")
      const worktrees = new GitWorktrees({ repo, root, install: false, identity: async () => APP })
      const first = await worktrees.open({ runId: "run-one-123", flow: guarded, trigger: ticket("FL0-274") })
      write(first.path)
      expect(await worktrees.close(first)).toMatchObject({ removed: false, reason: expect.stringContaining("uncommitted changes") })

      return { worktrees, path: first.path }
    }

    function mainChanges(files: Record<string, string>) {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text)
      git(repo, "add", ".")
      git(repo, "commit", "-qm", "main moved")
      git(repo, "push", "-q", "origin", "main")
    }

    it("keeps main's copy of a protected file the Run never touched, and the Run's own change", async () => {
      const { worktrees, path } = await keepWork(p => writeFileSync(join(p, "a.txt"), "run's a\n2\n3\n4\n5\n6\n7\n8\n9\n10\n"), "a\n2\n3\n4\n5\n6\n7\n8\n9\n10\n")
      // main also changes a far line of a.txt, which a plain merge over the dirty worktree refuses.
      mainChanges({ "flows/x.json": "main's\n", "a.txt": "a\n2\n3\n4\n5\n6\n7\n8\n9\nmain's 10\n" })

      const second = await worktrees.open({ runId: "run-two-456", flow: guarded, trigger: ticket("FL0-274") })

      expect(second.path).toBe(path)
      git(path, "add", "-A")
      git(path, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "work")
      expect(git(path, "show", "HEAD:flows/x.json")).toBe("main's")
      expect(git(path, "show", "HEAD:a.txt")).toBe("run's a\n2\n3\n4\n5\n6\n7\n8\n9\nmain's 10")
      expect(git(path, "for-each-ref", "refs/fl0/kept/")).toBe("")
    })

    it("drops a stale protected file whose name git would quote", async () => {
      const { worktrees, path } = await keepWork(p => {
        writeFileSync(join(p, "a.txt"), "run's a\n")
        writeFileSync(join(p, "flows/café.json"), "stale\n")
      })
      mainChanges({ "flows/x.json": "main's\n" })

      const second = await worktrees.open({ runId: "run-two-456", flow: guarded, trigger: ticket("FL0-274") })

      expect(existsSync(join(path, "flows/café.json"))).toBe(false)
      expect(second).toMatchObject({ dropped: ["flows/café.json"] })
    })

    it("keeps an ignored file the Run force-added alongside its other changes", async () => {
      const { worktrees, path } = await keepWork(p => {
        writeFileSync(join(p, ".gitignore"), "*.log\n")
        writeFileSync(join(p, "a.txt"), "run's a\n")
        writeFileSync(join(p, "kept.log"), "forced\n")
        git(p, "add", "-f", "kept.log")
      })
      mainChanges({ "flows/x.json": "main's\n" })

      await worktrees.open({ runId: "run-two-456", flow: guarded, trigger: ticket("FL0-274") })

      expect(read(join(path, "kept.log"))).toBe("forced\n")
      expect(read(join(path, "a.txt"))).toBe("run's a\n")
      // Still staged, as the Run left it: unstaged, an ignored file is skipped by the next `git add -A`.
      expect(git(path, "diff", "--cached", "--name-only")).toBe("kept.log")
    })

    it("drops a stale copy of a protected file from the kept changes, takes main's, and says so", async () => {
      const { worktrees, path } = await keepWork(p => {
        writeFileSync(join(p, "a.txt"), "run's a\n")
        writeFileSync(join(p, "flows/x.json"), "stale\n")
      })
      mainChanges({ "flows/x.json": "main's\n" })

      const second = await worktrees.open({ runId: "run-two-456", flow: guarded, trigger: ticket("FL0-274") })

      expect(read(join(path, "flows/x.json"))).toBe("main's\n")
      expect(read(join(path, "a.txt"))).toBe("run's a\n")
      expect(second).toMatchObject({ dropped: ["flows/x.json"], droppedRef: expect.stringMatching(/^refs\/fl0\/dropped\/fl0\/fl0-274\/[0-9a-f]+$/) })
      // A script or a person may have made that change on purpose, so the copy left out can still be read.
      const droppedRef = (second as { droppedRef: string }).droppedRef
      expect(git(path, "show", `${droppedRef}:flows/x.json`)).toBe("stale")
    })

    it("puts back a kept edit to a file that isn't UTF-8 byte for byte", async () => {
      const latin1 = (text: string) => Buffer.from(text, "latin1")
      const { worktrees, path } = await keepWork(p => writeFileSync(join(p, "a.txt"), latin1("caf\u00e9 run\n")))
      mainChanges({ "flows/x.json": "main's\n" })

      await worktrees.open({ runId: "run-two-456", flow: guarded, trigger: ticket("FL0-274") })

      expect(readFileSync(join(path, "a.txt"))).toEqual(latin1("caf\u00e9 run\n"))
    })

    it("leaves conflict markers for the agent when the Run's change and main's change the same lines", async () => {
      const { worktrees, path } = await keepWork(p => writeFileSync(join(p, "a.txt"), "run's a\n"))
      mainChanges({ "a.txt": "main's a\n" })

      await worktrees.open({ runId: "run-two-456", flow: guarded, trigger: ticket("FL0-274") })

      expect(read(join(path, "a.txt"))).toMatch(/<<<<<<<[\s\S]*main's a[\s\S]*run's a[\s\S]*>>>>>>>|<<<<<<<[\s\S]*run's a[\s\S]*main's a[\s\S]*>>>>>>>/)
      expect(git(path, "merge-base", "--is-ancestor", remoteMain(), "HEAD")).toBe("")
      const note = await workspaceNote(path)
      expect(note).toContain("putting the Run's kept changes back")
      expect(note).toContain("  - a.txt")
    })

    it("carries on unresolved put-back conflicts as they are when the Run stopped before resolving them", async () => {
      const { worktrees, path } = await keepWork(p => writeFileSync(join(p, "a.txt"), "run's a\n"))
      mainChanges({ "a.txt": "main's a\n" })
      const second = await worktrees.open({ runId: "run-two-456", flow: guarded, trigger: ticket("FL0-274") })
      expect(await worktrees.close(second)).toMatchObject({ removed: false })

      await worktrees.open({ runId: "run-three-789", flow: guarded, trigger: ticket("FL0-274") })

      expect(git(path, "diff", "--name-only", "--diff-filter=U")).toBe("a.txt")
      expect(await workspaceNote(path)).toContain("  - a.txt")
    })

    it("never loses the kept changes when the base merge is left in conflict", async () => {
      const { worktrees, path } = await keepWork(p => {
        writeFileSync(join(p, "a.txt"), "run's a\n")
        git(p, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "run's a")
        writeFileSync(join(p, "a.txt"), "run's a\nmore\n")
        writeFileSync(join(p, "notes.txt"), "draft\n")
      })
      mainChanges({ "a.txt": "main's a\n" })

      // git won't apply over a path the base merge left unmerged, so the Run stops naming the ref the changes are saved under.
      const err = await worktrees.open({ runId: "run-two-456", flow: guarded, trigger: ticket("FL0-274") }).then(() => undefined, (e: Error) => e)
      const ref = err?.message.match(/refs\/fl0\/kept\/fl0\/fl0-274\/[0-9a-f]+/)?.[0]
      expect(ref).toBeDefined()
      expect(git(path, "show", `${ref}:notes.txt`)).toBe("draft")
      expect(git(path, "show", `${ref}:a.txt`)).toBe("run's a\nmore")
    })

    it("refuses to reopen while a failed put-back's saved ref is left, naming it, until it is applied and deleted by hand", async () => {
      const { worktrees, path } = await keepWork(p => {
        writeFileSync(join(p, "a.txt"), "run's a\n")
        git(p, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "run's a")
        writeFileSync(join(p, "a.txt"), "run's a\nmore\n")
        writeFileSync(join(p, "notes.txt"), "draft\n")
      })
      mainChanges({ "a.txt": "main's a\n" })
      const err = await worktrees.open({ runId: "run-two-456", flow: guarded, trigger: ticket("FL0-274") }).then(() => undefined, (e: Error) => e)
      const ref = err?.message.match(/refs\/fl0\/kept\/fl0\/fl0-274\/[0-9a-f]+/)?.[0]
      expect(ref).toBeDefined()

      // Straight after, with the merge still in progress, a retry would otherwise build without the kept changes.
      await expect(worktrees.open({ runId: "run-three-789", flow: guarded, trigger: ticket("FL0-274") })).rejects.toThrow(ref!)

      // The merge finished by hand isn't enough: the kept changes are still only under the ref.
      writeFileSync(join(path, "a.txt"), "resolved\n")
      git(path, "add", "a.txt")
      git(path, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "merged", "--no-edit")
      writeFileSync(join(path, "later.txt"), "later\n")
      await expect(worktrees.open({ runId: "run-four-012", flow: guarded, trigger: ticket("FL0-274") })).rejects.toThrow(ref!)
      expect(git(path, "show", `${ref}:notes.txt`)).toBe("draft")

      git(path, "update-ref", "-d", ref!)
      await worktrees.open({ runId: "run-five-345", flow: guarded, trigger: ticket("FL0-274") })
      expect(read(join(path, "later.txt"))).toBe("later\n")
    })
  })

  describe("a Run stacked on its blocker's branch", () => {
    const APP = { name: "fl0-app[bot]", email: "app@example.invalid" }
    const stacked = flow("true", { type: "worktree", branch: "fl0/{{trigger.issue.key}}", base: "{{trigger.stacksOn.branch}}" })
    const onA = { issue: { key: "FL0-2" }, stacksOn: { key: "FL0-1", pr: 1, branch: "fl0/fl0-1" } }

    // A commit pushed to the blocker's branch from a scratch clone, as its own Run does.
    function pushToBlocker(name: string): string {
      const clone = join(dir, "clone")
      if (!existsSync(clone)) execFileSync("git", ["clone", "-q", remote, clone])
      git(clone, "fetch", "-q", "origin")
      git(clone, "checkout", "-q", "-B", "fl0/fl0-1", (git(clone, "ls-remote", "--heads", "origin", "fl0/fl0-1") ? "origin/fl0/fl0-1" : "origin/main"))
      writeFileSync(join(clone, name), `${name}\n`)
      git(clone, "add", name)
      git(clone, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", name)
      git(clone, "push", "-q", "origin", "HEAD:refs/heads/fl0/fl0-1")
      return git(clone, "rev-parse", "HEAD")
    }

    it("starts from the blocker's head, and merges its later commits in on the next Run", async () => {
      const tip = pushToBlocker("a.txt")
      const worktrees = new GitWorktrees({ repo, root, install: false, identity: async () => APP })

      const first = await worktrees.open({ runId: "run-one-123", flow: stacked, trigger: onA })

      expect(first).toMatchObject({ branch: "fl0/fl0-2", baseRef: "origin/fl0/fl0-1", baseCommit: tip, base: tip })
      expect(git(first.path, "rev-parse", "HEAD")).toBe(tip)
      writeFileSync(join(first.path, "b.txt"), "b\n")
      git(first.path, "add", "b.txt")
      git(first.path, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "b")
      const own = git(first.path, "rev-parse", "HEAD")
      git(first.path, "push", "-q", "origin", "HEAD")
      expect(await worktrees.close(first)).toMatchObject({ removed: true })

      const later = pushToBlocker("c.txt")
      const second = await worktrees.open({ runId: "run-two-456", flow: stacked, trigger: onA })

      expect(second).toMatchObject({ baseRef: "origin/fl0/fl0-1", baseCommit: later })
      // A merge, never a rebase: the Run's own commit is kept as it was, with the blocker's head as the second parent (ADR 0021).
      expect(git(second.path, "rev-parse", "HEAD^1", "HEAD^2").split("\n")).toEqual([own, later])
      expect(readFileSync(join(second.path, "c.txt"), "utf8")).toBe("c.txt\n")
    })

    it("starts from the remote's default branch when the template renders empty", async () => {
      pushToBlocker("a.txt")
      const worktrees = new GitWorktrees({ repo, root, install: false })

      const ws = await worktrees.open({ runId: "run-one-123", flow: stacked, trigger: ticket("FL0-3") })

      expect(ws).toMatchObject({ baseRef: "origin/main", baseCommit: git(repo, "rev-parse", "main") })
    })

    it("fails rather than build on main when the blocker's branch isn't on the remote", async () => {
      const wt = new GitWorktrees({ repo, root, install: false })

      await expect(wt.open({ runId: "run-one-123", flow: stacked, trigger: onA })).rejects.toThrow(/fl0\/fl0-1/)
      expect(worktrees()).toEqual([`worktree ${repo}`])
    })

    it("records the stack the Run is built on in its trigger data, with the blocker's head", async () => {
      const tip = pushToBlocker("a.txt")
      const e = engine()
      const runId = e.start(flow("echo '{{trigger.stack.on}} {{trigger.stack.pr}} {{trigger.stack.branch}} {{trigger.stack.sha}}'", stacked.workspace), onA)

      expect((await e.run(runId)).status).toBe("succeeded")
      expect(ofKind(runId, "workspace.opened")[0]!.stack).toEqual({ on: "FL0-1", pr: 1, branch: "fl0/fl0-1", sha: tip })
      expect(stdout(runId)).toBe(`FL0-1 1 fl0/fl0-1 ${tip}`)
    })
  })

  it("leaves a worktree alone while the run that opened it still has it", async () => {
    const worktrees = new GitWorktrees({ repo, root, install: false })
    const f = flow("true")
    const held = await worktrees.open({ runId: "aaaaaaaa-1", flow: f, trigger: ticket("FL0-32") })
    writeFileSync(join(held.path, "notes.txt"), "draft\n")

    await expect(worktrees.open({ runId: "bbbbbbbb-2", flow: f, trigger: ticket("FL0-32") })).rejects.toThrow(/fl0\/fl0-32/)

    expect(await worktrees.close(held)).toMatchObject({ removed: false })
    expect(await worktrees.open({ runId: "cccccccc-3", flow: f, trigger: ticket("FL0-32") })).toMatchObject({ path: held.path })
  })

  it("fails the run when the trigger lacks what the branch is named from", async () => {
    const e = engine()
    const runId = e.start(flow("true"), {})

    expect(await e.run(runId)).toMatchObject({ status: "failed", reason: expect.stringContaining("no value for {{trigger.issue.key}}") })
    expect(worktrees()).toEqual([`worktree ${repo}`])
  })

  it("runs a flow without a worktree in the shared folder", async () => {
    const shared = dir
    const workspaces = new FlowWorkspaces({ shared: new SharedFolder(shared), worktree: new GitWorktrees({ repo, root, install: false }) })
    const e = new Engine({ log, executors: basicExecutors, workspaces })
    const runId = e.start(flow("pwd", { type: "shared" }), {})

    expect((await e.run(runId)).status).toBe("succeeded")
    expect(stdout(runId)).toBe(shared)
    expect([...ofKind(runId, "workspace.removed"), ...ofKind(runId, "workspace.kept")]).toEqual([])
  })
})

describe("slugBranch", () => {
  it.each([
    ["fl0/FL0-14", "fl0/fl0-14"],
    ["fl0/Fix the login bug!", "fl0/fix-the-login-bug"],
    ["fl0//..weird..name.lock", "fl0/weird.name"],
    ["fl0/", "fl0"],
    ["", ""],
  ])("turns %j into %j", (raw, branch) => {
    expect(slugBranch(raw)).toBe(branch)
  })
})
