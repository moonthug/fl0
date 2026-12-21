import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Policy, type Flow } from "@fl0/graph"
import { runCommand } from "./executors/command.ts"
import { AgentExecutor, commitAs, commitEnv, draftCommitQuery } from "./git-env.ts"
import type { QueryFn } from "./providers/claude.ts"
import { SkillLibrary } from "./skills.ts"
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

  it("reaches an agent Node's environment when the App is asked as the Node starts, with the query still called at once", async () => {
    commitAs(async () => APP)
    const seen: Parameters<QueryFn>[0][] = []
    const stub: QueryFn = params => { seen.push(params); return (async function* () {})() }
    const node = { id: "a", type: "agent", prompt: "hi", tools: [], skills: [], output: { type: "object" }, budgetUsd: 1, maxTurns: 1 } as unknown as Parameters<AgentExecutor["run"]>[0]
    mkdirSync(join(dir, "skills-lib", ".claude-plugin"), { recursive: true })
    writeFileSync(join(dir, "skills-lib", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "fl0" }))
    const executor = new AgentExecutor({ library: new SkillLibrary(join(dir, "skills-lib")), query: stub })

    const result = await executor.run(node, { ...ctx(repo), policy: Policy.parse({ budgetUsd: 1 }) }, new AbortController().signal)

    expect(seen, JSON.stringify(result)).toHaveLength(1)
    expect(seen[0]!.options!.env).toMatchObject({ GIT_AUTHOR_NAME: APP.name, GIT_COMMITTER_EMAIL: APP.email })
  })

  it("is left to git config when fl0 has no App to commit as", async () => {
    expect(Object.keys(await commitEnv({})).filter(name => /AUTHOR|COMMITTER/.test(name))).toEqual([])
  })

  const flow = { id: "f", workspace: { type: "worktree", branch: "fl0/{{run.id}}" } } as unknown as Flow
  const withOrigin = () => {
    const origin = join(dir, "origin.git")
    git(dir, "clone", "-q", "--bare", repo, origin)
    git(repo, "remote", "add", "origin", origin)
  }
  const last = (cwd: string) => git(cwd, "log", "-1", "--format=%an <%ae>|%cn <%ce>")

  it("is the same in a shared folder whether or not a Run's worktree was opened first: it is asked of the App as each Node starts", async () => {
    withOrigin()
    // As the engine is built: the lookup, not its answer.
    commitAs(async () => APP)

    expect((await run(repo, "git commit -q --allow-empty -m before")).exitCode).toBe(0)
    expect(last(repo)).toBe(`${APP_LINE}|${APP_LINE}`)

    const workspace = await new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, identity: async () => APP }).open({ runId: "abcdef123456", flow, trigger: {} })
    await run(workspace.path, "git commit -q --allow-empty -m work")
    await run(repo, "git commit -q --allow-empty -m after")

    expect(last(workspace.path)).toBe(`${APP_LINE}|${APP_LINE}`)
    expect(last(repo)).toBe(`${APP_LINE}|${APP_LINE}`)
  })

  it("is not set by opening a worktree: a Run resumed after a restart, which opens none, commits as the App all the same", async () => {
    withOrigin()
    const workspace = await new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, identity: async () => APP }).open({ runId: "abcdef123456", flow, trigger: {} })

    await run(workspace.path, "git commit -q --allow-empty -m 'no App asked'")
    expect(last(workspace.path)).toBe("Sam Person <sam@example.invalid>|Sam Person <sam@example.invalid>")

    commitAs(async () => APP)
    await run(workspace.path, "git commit -q --allow-empty -m resumed")
    expect(last(workspace.path)).toBe(`${APP_LINE}|${APP_LINE}`)
  })

  it("stays the App's when a later lookup fails", async () => {
    let fails = false
    commitAs(async () => { if (fails) throw new Error("no token"); return APP })
    await run(repo, "git commit -q --allow-empty -m first")
    fails = true

    await run(repo, "git commit -q --allow-empty -m second")

    expect(last(repo)).toBe(`${APP_LINE}|${APP_LINE}`)
  })

  it("still opens a worktree when the App can't be asked", async () => {
    withOrigin()
    const worktrees = new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, identity: async () => { throw new Error("no App") } })

    await expect(worktrees.open({ runId: "abcdef123456", flow, trigger: {} })).resolves.toMatchObject({ type: "worktree" })
  })
})
