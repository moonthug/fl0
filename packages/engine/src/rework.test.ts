import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { runCommand } from "./executors/command.ts"
import { commitAs } from "./git-env.ts"
import { GitWorktrees } from "./workspaces/git-worktrees.ts"

const APP = { name: "acme-app[bot]", email: "1+acme-app[bot]@users.noreply.github.com" }
const APP_LINE = `${APP.name} <${APP.email}>`
const flow = { id: "f", workspace: { type: "worktree", branch: "fl0/{{trigger.key}}" } } as unknown as Flow

// Real git against a bare origin, on a machine whose git config names a person.
describe("a rework of a PR that main has moved past", () => {
  const before = { ...process.env }
  let dir: string
  let origin: string
  let repo: string
  let earlier: string[]
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
  const commit = (file: string, text: string, ...message: string[]) => {
    writeFileSync(join(repo, file), text)
    git(repo, "add", file)
    git(repo, "-c", `user.name=${APP.name}`, "-c", `user.email=${APP.email}`, "commit", "-q", ...message.flatMap(m => ["-m", m]))

    return git(repo, "rev-parse", "HEAD")
  }
  const open = () => new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, fetchEnv: async () => ({}), identity: async () => APP }).open({ runId: "abcdef123456", flow, trigger: { key: "T-1" } })
  // A script Node in the Run's workspace, as the Flow's own commit step is.
  const node = (workspace: string, script: string) =>
    runCommand(["sh", "-c", script], 30, { runId: "r1", data: { run: { id: "r1" }, trigger: {}, nodes: {} }, workspace, policy: { budgetUsd: 1, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] }, remainingUsd: 1 }, new AbortController().signal)
  const isAncestor = (sha: string, of: string) => git(origin, "merge-base", sha, of) === sha

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-rework-"))
    writeFileSync(join(dir, "gitconfig"), "[user]\n\tname = Sam Person\n\temail = sam@example.invalid\n[init]\n\tdefaultBranch = main\n")
    process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig")
    process.env.GIT_CONFIG_NOSYSTEM = "1"
    origin = join(dir, "origin.git")
    repo = join(dir, "repo")
    git(dir, "init", "-q", "--bare", origin)
    git(dir, "clone", "-q", origin, repo)
    commit("README.md", "one\n", "first")
    git(repo, "push", "-q", "origin", "main")
    // The PR: two commits, pushed, and no longer on this machine.
    git(repo, "checkout", "-q", "-b", "fl0/t-1")
    earlier = [commit("a.txt", "a\n", "T-1 Add the flag", "The first round's description."), commit("b.txt", "b\n", "T-1 Add the flag", "The second round's.")]
    git(repo, "push", "-q", "origin", "fl0/t-1")
    git(repo, "checkout", "-q", "main")
    git(repo, "branch", "-q", "-D", "fl0/t-1")
    // main moves on.
    commit("README.md", "one\ntwo\n", "Someone else's PR")
    git(repo, "push", "-q", "origin", "main")
  })
  afterEach(() => {
    commitAs(undefined)
    for (const name of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]) delete process.env[name]
    Object.assign(process.env, before)
    rmSync(dir, { recursive: true, force: true })
  })

  it("pushes with a plain push, and the PR keeps its earlier commits under main merged in", async () => {
    const workspace = await open()
    expect((await node(workspace.path, "echo c > c.txt && git add -A && git commit -q -m 'T-1 Add the flag' -m 'The rework.'")).exitCode).toBe(0)

    // No force and no lease: the branch only moved forward.
    git(workspace.path, "push", "-q", "origin", "HEAD:refs/heads/fl0/t-1")

    const head = git(origin, "rev-parse", "refs/heads/fl0/t-1")
    expect(head).toBe(git(workspace.path, "rev-parse", "HEAD"))
    for (const sha of earlier) expect(isAncestor(sha, head)).toBe(true)
    expect(isAncestor(git(origin, "rev-parse", "refs/heads/main"), head)).toBe(true)
    // Nothing was rewritten, so each earlier commit still has its whole message.
    expect(git(origin, "log", "-1", "--format=%B", earlier[0]!)).toBe("T-1 Add the flag\n\nThe first round's description.")
  })

  it("makes no commit as anyone but the App, with git config set to someone else: the merge and the build's commit", async () => {
    const workspace = await open()
    await node(workspace.path, "echo c > c.txt && git add -A && git commit -q -m work")

    const made = git(workspace.path, "log", "--format=%an <%ae>|%cn <%ce>", "HEAD", "--not", "origin/fl0/t-1", "origin/main").split("\n")
    expect(made).toHaveLength(2)
    expect(new Set(made)).toEqual(new Set([`${APP_LINE}|${APP_LINE}`]))
  })

  it("leaves the branch as it is on GitHub when main conflicts with it, with nothing half merged", async () => {
    commit("a.txt", "main's a\n", "Someone else's change to a.txt")
    git(repo, "push", "-q", "origin", "main")

    const workspace = await open()

    expect(git(workspace.path, "rev-parse", "HEAD")).toBe(earlier[1])
    expect(git(workspace.path, "status", "--porcelain")).toBe("")
  })
})
