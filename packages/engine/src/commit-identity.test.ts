import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { Flow } from "@fl0/graph"
import { runCommand } from "./executors/command.ts"
import { commitAs, draftCommitEnv, draftCommitQuery } from "./git-env.ts"
import type { QueryFn } from "./providers/claude.ts"
import { GitWorktrees } from "./workspaces/git-worktrees.ts"

const APP = { name: "acme-app[bot]", email: "1+acme-app[bot]@users.noreply.github.com" }
const APP_LINE = `${APP.name} <${APP.email}>`

describe("the identity of a commit a Run makes", () => {
  const before = { ...process.env }
  let dir: string
  let repo: string
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
  const ctx = (workspace: string) => ({ runId: "r1", data: { run: { id: "r1" }, trigger: {}, nodes: {} }, workspace, policy: { budgetUsd: 1, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] }, remainingUsd: 1 })
  const run = (workspace: string, script: string) => runCommand(["sh", "-c", script], 30, ctx(workspace), new AbortController().signal)

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-identity-"))
    // The machine's git config names someone else, globally and in the repo.
    writeFileSync(join(dir, "gitconfig"), "[user]\n\tname = Sam Person\n\temail = sam@example.invalid\n[init]\n\tdefaultBranch = main\n")
    process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig")
    process.env.GIT_CONFIG_NOSYSTEM = "1"
    repo = join(dir, "repo")
    git(dir, "init", "-q", repo)
    git(repo, "config", "user.name", "Sam Person")
    git(repo, "config", "user.email", "sam@example.invalid")
    git(repo, "commit", "-q", "--allow-empty", "-m", "first")
  })
  afterEach(() => {
    commitAs(undefined)
    for (const name of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]) delete process.env[name]
    Object.assign(process.env, before)
    rmSync(dir, { recursive: true, force: true })
  })

  it("is the App's for every commit a script Node makes, whatever git config says: a commit, a merge and a rebase", async () => {
    commitAs(APP)
    git(repo, "checkout", "-q", "-b", "work")

    expect((await run(repo, "echo a > a && git add a && git commit -q -m work -m body")).exitCode).toBe(0)
    git(repo, "checkout", "-q", "main")
    git(repo, "commit", "-q", "--allow-empty", "-m", "main moved")
    git(repo, "checkout", "-q", "work")
    expect((await run(repo, "git merge -q --no-edit main")).exitCode).toBe(0)
    // Even where a script names someone else with -c, as a rebase that rewrites the branch would.
    expect((await run(repo, "git -c user.name=Other -c user.email=other@example.invalid rebase -q main")).exitCode).toBe(0)
    expect((await run(repo, "echo b > b && git add b && git commit -q -m more")).exitCode).toBe(0)

    const made = git(repo, "log", "--format=%an <%ae>|%cn <%ce>", "main..HEAD").split("\n")
    expect(made.length).toBeGreaterThanOrEqual(2)
    expect(new Set(made)).toEqual(new Set([`${APP_LINE}|${APP_LINE}`]))
  })

  it("reaches an agent Node's environment too", async () => {
    commitAs(APP)
    const seen: Parameters<QueryFn>[0][] = []
    const stub: QueryFn = params => { seen.push(params); return (async function* () {})() }

    for await (const _ of draftCommitQuery(stub)({ prompt: "hi" })) void _

    expect(seen[0]!.options!.env).toMatchObject({ GIT_AUTHOR_NAME: APP.name, GIT_AUTHOR_EMAIL: APP.email, GIT_COMMITTER_NAME: APP.name, GIT_COMMITTER_EMAIL: APP.email })
  })

  it("is left to git config when fl0 has no App to commit as", () => {
    expect(Object.keys(draftCommitEnv({})).filter(name => /AUTHOR|COMMITTER/.test(name))).toEqual([])
  })

  it("is asked for when a Run's worktree opens, so every Node after it commits as the App", async () => {
    const origin = join(dir, "origin.git")
    git(dir, "clone", "-q", "--bare", repo, origin)
    git(repo, "remote", "add", "origin", origin)
    const flow = { id: "f", workspace: { type: "worktree", branch: "fl0/{{run.id}}" } } as unknown as Flow
    const worktrees = new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, identity: async () => APP })

    const workspace = await worktrees.open({ runId: "abcdef123456", flow, trigger: {} })
    expect((await run(workspace.path, "git commit -q --allow-empty -m work")).exitCode).toBe(0)

    expect(git(workspace.path, "log", "-1", "--format=%an <%ae>|%cn <%ce>")).toBe(`${APP_LINE}|${APP_LINE}`)
  })

  it("still opens a worktree when the App can't be asked", async () => {
    const origin = join(dir, "origin.git")
    git(dir, "clone", "-q", "--bare", repo, origin)
    git(repo, "remote", "add", "origin", origin)
    const flow = { id: "f", workspace: { type: "worktree", branch: "fl0/{{run.id}}" } } as unknown as Flow
    const worktrees = new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, identity: async () => { throw new Error("no App") } })

    await expect(worktrees.open({ runId: "abcdef123456", flow, trigger: {} })).resolves.toMatchObject({ type: "worktree" })
  })

  it("stays the App's for a Run under way when a later Run's worktree can't ask the App", async () => {
    const origin = join(dir, "origin.git")
    git(dir, "clone", "-q", "--bare", repo, origin)
    git(repo, "remote", "add", "origin", origin)
    const flow = { id: "f", workspace: { type: "worktree", branch: "fl0/{{run.id}}" } } as unknown as Flow
    let fails = false
    const worktrees = new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, identity: async () => { if (fails) throw new Error("no token"); return APP } })
    const first = await worktrees.open({ runId: "abcdef123456", flow, trigger: {} })
    fails = true
    const second = await worktrees.open({ runId: "123456abcdef", flow, trigger: {} })

    for (const workspace of [first, second]) {
      expect((await run(workspace.path, "git commit -q --allow-empty -m work")).exitCode).toBe(0)
      expect(git(workspace.path, "log", "-1", "--format=%an <%ae>|%cn <%ce>")).toBe(`${APP_LINE}|${APP_LINE}`)
    }
  })
})
