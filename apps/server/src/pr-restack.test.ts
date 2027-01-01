import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type GhResult, type GithubOptions, createGithub, createItsaplan, withoutMarkers } from "@fl0/adapters"
import { fakePlan } from "@fl0/adapters/testing"
import { Engine, MemoryEventLog, StoreExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { Flow, validateFlow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/pr-restack.json", import.meta.url), "utf8"))
const ok = (value: unknown): GhResult => ({ exitCode: 0, stdout: JSON.stringify(value), stderr: "" })
const APP = { name: "fl0-app[bot]", email: "1+fl0-app[bot]@users.noreply.github.com" }
const READY = 101
const IN_PROGRESS = 102
const IN_REVIEW = 105

type Setup = { base?: string; author?: string; state?: string; title?: string; column?: number; delegate?: string | null }

// The real Flow on real git, with a bare repo as GitHub: PR #7 on fl0/tst-1 is squash-merged, and PR #8 on fl0/tst-2 was stacked on it.
describe("pr-restack", () => {
  let dir: string
  let origin: string
  let workspace: string
  let other: string
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
  const commit = (file: string, text: string, message: string) => {
    writeFileSync(join(other, file), text)
    git(other, "add", file)
    git(other, "commit", "-q", "-m", message)
  }
  const onBranch = (branch: string, work: () => void) => {
    git(other, "checkout", "-q", branch)
    work()
    git(other, "push", "-q", "origin", branch)
  }
  const shown = (file: string) => git(origin, "show", `fl0/tst-2:${file}`)
  const stackedHead = () => git(origin, "rev-parse", "fl0/tst-2")

  beforeEach(() => {
    for (const name of ["FL0_GITHUB_SIGN_COMMITS", "FL0_GITHUB_ACCOUNT", "FL0_GITHUB_APP_ID", "FL0_GITHUB_APP_KEY", "FL0_GITHUB_APP_INSTALLATION"]) vi.stubEnv(name, "")
    dir = mkdtempSync(join(tmpdir(), "fl0-pr-restack-"))
    writeFileSync(join(dir, "gitconfig"), `[user]\n\tname = ${APP.name}\n\temail = ${APP.email}\n[init]\n\tdefaultBranch = main\n`)
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(dir, "gitconfig"))
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1")
    origin = join(dir, "moonthug", "fl0.git")
    workspace = join(dir, "workspace")
    other = join(dir, "other")
    mkdirSync(join(dir, "moonthug"))
    git(dir, "init", "-q", "--bare", origin)
    git(dir, "clone", "-q", origin, other)
    commit("old.txt", "a\nb\nc\n", "first")
    git(other, "push", "-q", "origin", "main")

    git(other, "branch", "fl0/tst-1")
    onBranch("fl0/tst-1", () => {
      commit("new.txt", "one\ntwo\n", "TST-1 new file")
      commit("old.txt", "a\nb, from 1\nc\n", "TST-1 old file")
    })
    git(other, "branch", "fl0/tst-2")
    onBranch("fl0/tst-2", () => {
      commit("new.txt", "one\ntwo, from 2\n", "TST-2 new file")
      commit("old.txt", "a\nb, from 1 then 2\nc\n", "TST-2 old file")
    })
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  // Squash-merges fl0/tst-1 and deletes it, as GitHub does, then runs the Flow for PR #8.
  async function restack(o: Setup = {}) {
    const head = git(origin, "rev-parse", "fl0/tst-1")
    onBranch("main", () => {
      git(other, "merge", "-q", "--squash", "origin/fl0/tst-1")
      git(other, "commit", "-q", "-m", "TST-1 (#7)")
    })
    const squash = git(other, "rev-parse", "HEAD")
    git(other, "push", "-q", "origin", "--delete", "fl0/tst-1")
    git(dir, "clone", "-q", origin, workspace)

    const plan = fakePlan()
    plan.add({ title: "Blocker", columnId: 103 })
    plan.add({ title: "Use it", columnId: o.column ?? IN_REVIEW, delegateUserId: o.delegate === null ? null : "u-bot" })
    const ghCalls: string[][] = []
    const github = createGithub({
      repo: "moonthug/fl0",
      gitBase: dir,
      app: { token: async () => "ghs_test", identity: async () => APP } as unknown as NonNullable<GithubOptions["app"]>,
      git: async (args, env) => {
        const { status, stdout, stderr } = spawnSync("git", args, { encoding: "utf8", env: { ...process.env, ...env } })

        return { exitCode: status ?? 1, stdout, stderr }
      },
      gh: async args => {
        ghCalls.push(args)
        const line = args.join(" ")
        if (line.startsWith("repo view")) return ok({ nameWithOwner: "moonthug/fl0", defaultBranchRef: { name: "main" } })
        if (line.includes("--paginate")) return ok([[]])
        if (line.includes("POST")) return ok({ id: 1, html_url: "u" })

        return ok({
          number: 8, title: o.title ?? "TST-2 Use it", html_url: "https://github.com/moonthug/fl0/pull/8", state: o.state ?? "open", merged: false, mergeable: null,
          user: { login: o.author ?? "fl0-app[bot]" }, head: { ref: "fl0/tst-2", sha: stackedHead() }, base: { ref: o.base ?? "fl0/tst-1" },
        })
      },
    })
    const adapters = { github, itsaplan: createItsaplan({ client: async () => plan.client }) }
    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })

    const workspaces: Workspaces = {
      open: async () => ({ type: "worktree", path: workspace, branch: "fl0/restack-r1", base: "abc", baseRef: "origin/main", baseCommit: "abc" }),
      close: async () => ({ removed: true }),
    }
    const before = stackedHead()
    const engine = new Engine({ log: new MemoryEventLog(), workspaces, sleep: async () => {}, executors: { ...basicExecutors, store: new StoreExecutor(adapters) } })
    const result = await engine.run(engine.start(Flow.parse(flowJson), { number: 8, merged: 7, branch: "fl0/tst-1", head, squash }))

    return {
      result, before, plan,
      retargets: ghCalls.filter(c => c.includes("PATCH")).map(c => c.at(-1)),
      comments: ghCalls.filter(c => c.includes("POST")).map(c => withoutMarkers(c.find(a => a.startsWith("body="))!.slice(5))),
      notes: plan.calls.filter(c => c.tool === "add_comment").map(c => withoutMarkers(c.args.body as string)),
      column: plan.issues[1]!.columnId,
    }
  }
  const addsToBranch = (before: string) => git(origin, "merge-base", before, "fl0/tst-2") === before
  const hasMain = () => git(origin, "merge-base", "main", "fl0/tst-2") === git(origin, "rev-parse", "main")

  it("points it at main and brings main in without a conflict, though both tickets changed the same lines", async () => {
    onBranch("main", () => commit("other.txt", "x\n", "Someone else's"))
    const { result, before, retargets, comments, column } = await restack()

    expect(result).toEqual({ status: "succeeded" })
    expect(retargets).toEqual(["base=main"])
    expect([shown("new.txt"), shown("old.txt"), shown("other.txt")]).toEqual(["one\ntwo, from 2", "a\nb, from 1 then 2\nc", "x"])
    expect(hasMain()).toBe(true)
    expect(addsToBranch(before)).toBe(true)
    expect(git(origin, "diff", "--name-only", "main", "fl0/tst-2").split("\n")).toEqual(["new.txt", "old.txt"])
    expect(comments).toEqual([])
    expect(column).toBe(IN_REVIEW)
  })

  it("takes in commits the merged PR gained after this one was built on it", async () => {
    onBranch("fl0/tst-1", () => commit("late.txt", "late\n", "TST-1 reviewed"))
    const { result } = await restack()

    expect(result).toEqual({ status: "succeeded" })
    expect(shown("late.txt")).toBe("late")
    expect(shown("new.txt")).toBe("one\ntwo, from 2")
    expect(hasMain()).toBe(true)
  })

  it("leaves the base alone when GitHub has already moved it, and still brings main in", async () => {
    const { result, retargets } = await restack({ base: "main" })

    expect(result).toEqual({ status: "succeeded" })
    expect(retargets).toEqual([])
    expect(hasMain()).toBe(true)
  })

  it("pushes nothing on a real conflict, names the files on the PR and the ticket, and moves the ticket to Todo", async () => {
    onBranch("fl0/tst-1", () => commit("new.txt", "one\ntwo, reviewed\n", "TST-1 reviewed"))
    const { result, before, comments, notes, column } = await restack()

    expect(result).toEqual({ status: "succeeded" })
    expect(stackedHead()).toBe(before)
    expect(comments).toEqual([expect.stringMatching(/#7, which this was stacked on[\s\S]*\n\n- `new\.txt`\n\nNothing was pushed/)])
    expect(notes).toEqual([expect.stringMatching(/^\*\*Review of PR #8: [\s\S]*\n\n- `new\.txt`\n\n/)])
    expect(column).toBe(READY)
    expect(git(workspace, "status", "--porcelain")).toBe("")
  })

  it("leaves a conflict on a person's ticket to them, saying so on the PR only", async () => {
    onBranch("fl0/tst-1", () => commit("new.txt", "one\ntwo, reviewed\n", "TST-1 reviewed"))
    const { comments, notes, column } = await restack({ delegate: null })

    expect(comments).toHaveLength(1)
    expect(notes).toEqual([])
    expect(column).toBe(IN_REVIEW)
  })

  it("only points it at main while its ticket is being built, as a push would get in that Run's way", async () => {
    const { result, before, retargets } = await restack({ column: IN_PROGRESS })

    expect(result).toEqual({ status: "succeeded" })
    expect(retargets).toEqual(["base=main"])
    expect(stackedHead()).toBe(before)
  })

  it("brings main into a PR whose title names no ticket", async () => {
    const { result } = await restack({ title: "Use it" })

    expect(result).toEqual({ status: "succeeded" })
    expect(hasMain()).toBe(true)
  })

  it.each([
    ["someone else's PR", { author: "someone" }],
    ["a PR closed since", { state: "closed" }],
    ["a PR moved to another branch since", { base: "fl0/tst-9" }],
  ] as [string, Setup][])("leaves alone %s", async (_, o) => {
    const { result, before, retargets, comments } = await restack(o)

    expect(result).toEqual({ status: "succeeded" })
    expect(retargets).toEqual([])
    expect(comments).toEqual([])
    expect(stackedHead()).toBe(before)
  })
})
