import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { runCommand } from "./executors/command.ts"
import { commitAs } from "./git-env.ts"
import { GitWorktrees } from "./workspaces/git-worktrees.ts"
import { workspaceNote } from "./workspaces/note.ts"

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
    // As the engine is built: every Node asks the App who commits.
    commitAs(async () => APP)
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

  it("hands a merge that conflicts to the build in progress, and the Run still pushes without a rewrite", async () => {
    commit("a.txt", "main's a\n", "Someone else's change to a.txt")
    git(repo, "push", "-q", "origin", "main")

    const workspace = await open()

    // Nothing is rewritten: the branch stands at the PR's head, with main's merge waiting on its conflict.
    expect(git(workspace.path, "rev-parse", "HEAD")).toBe(earlier[1])
    expect(git(workspace.path, "diff", "--name-only", "--diff-filter=U")).toBe("a.txt")
    const note = await workspaceNote(workspace.path)
    expect(note).toContain("A merge of origin/main is in progress")
    expect(note).toContain("- a.txt")
    // A Flow with no commit step of its own has its agent conclude the merge.
    expect(note).toContain("Where your task says to commit or abort the merge yourself, do as it says")

    // The build resolves it, and the Flow's commit concludes the merge as the App.
    writeFileSync(join(workspace.path, "a.txt"), "both\n")
    expect((await node(workspace.path, "git add -A && git commit -q -m 'T-1 Add the flag'")).exitCode).toBe(0)
    git(workspace.path, "push", "-q", "origin", "HEAD:refs/heads/fl0/t-1")

    const head = git(origin, "rev-parse", "refs/heads/fl0/t-1")
    expect(git(origin, "rev-list", "--parents", "-1", head).split(" ")).toHaveLength(3)
    expect(git(origin, "log", "-1", "--format=%an <%ae>|%cn <%ce>", head)).toBe(`${APP_LINE}|${APP_LINE}`)
    for (const sha of earlier) expect(isAncestor(sha, head)).toBe(true)
    expect(isAncestor(git(origin, "rev-parse", "refs/heads/main"), head)).toBe(true)
  })

  it("keeps a conflicting merge an earlier Run left in its kept worktree, with what was resolved in it", async () => {
    commit("a.txt", "main's a\n", "Someone else's change to a.txt")
    git(repo, "push", "-q", "origin", "main")
    const worktrees = new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, fetchEnv: async () => ({}), identity: async () => APP })
    const first = await worktrees.open({ runId: "abcdef123456", flow, trigger: { key: "T-1" } })
    writeFileSync(join(first.path, "a.txt"), "half resolved\n")
    expect(await worktrees.close(first)).toMatchObject({ removed: false })

    const second = await worktrees.open({ runId: "123456abcdef", flow, trigger: { key: "T-1" } })

    expect(realpathSync(second.path)).toBe(realpathSync(first.path))
    expect(readFileSync(join(second.path, "a.txt"), "utf8")).toBe("half resolved\n")
    expect(git(second.path, "rev-parse", "-q", "--verify", "MERGE_HEAD")).toBe(git(origin, "rev-parse", "refs/heads/main"))
  })

  it("tells every agent in a Run's worktree to merge, never rewrite, and where screenshots go", async () => {
    const workspace = await open()

    const note = await workspaceNote(workspace.path)

    expect(note).toMatch(/Never rebase, squash, amend or reset/)
    expect(note).toContain("only with `git merge`")
    expect(note).toMatch(/screenshots.*`\.fl0\/`.*never commit/i)
    expect(note).not.toContain("is in progress")
    // A folder that is no git checkout has no branch to protect.
    expect(await workspaceNote(dir)).toBe("")
  })

  it("commits no screenshot a build leaves, even on a PR cut before .gitignore named them", async () => {
    commit(".gitignore", "screenshots\n.fl0\n", "Ignore screenshots")
    git(repo, "push", "-q", "origin", "main")
    const workspace = await open()
    for (const folder of ["screenshots", "docs/screenshots", ".fl0/review"]) {
      mkdirSync(join(workspace.path, folder), { recursive: true })
      writeFileSync(join(workspace.path, folder, "home.png"), "png")
    }
    writeFileSync(join(workspace.path, "c.txt"), "c\n")

    // The Flow's own commit step.
    expect((await node(workspace.path, "git add -A && git commit -q -m work")).exitCode).toBe(0)

    expect(git(workspace.path, "show", "--name-only", "--format=", "HEAD")).toBe("c.txt")
  })

  // Someone pushes to the PR from another clone while this machine holds commits of its own on the branch.
  const diverge = (theirs: [string, string], ours: [string, string]) => {
    const other = join(dir, "other")
    git(dir, "clone", "-q", "--branch", "fl0/t-1", origin, other)
    writeFileSync(join(other, theirs[0]), theirs[1])
    git(other, "add", theirs[0])
    git(other, "-c", `user.name=${APP.name}`, "-c", `user.email=${APP.email}`, "commit", "-q", "-m", "pushed from elsewhere")
    git(other, "push", "-q", "origin", "fl0/t-1")
    git(repo, "checkout", "-q", "-b", "fl0/t-1", "origin/fl0/t-1")
    const local = commit(...ours, "unpublished work")
    git(repo, "checkout", "-q", "main")

    return { local, remote: git(other, "rev-parse", "HEAD") }
  }

  it("joins the PR's head on GitHub to commits only this machine has, so the push still isn't rejected", async () => {
    const { local, remote } = diverge(["e.txt", "e\n"], ["d.txt", "d\n"])

    const workspace = await open()
    git(workspace.path, "push", "-q", "origin", "HEAD:refs/heads/fl0/t-1")

    const head = git(origin, "rev-parse", "refs/heads/fl0/t-1")
    for (const sha of [local, remote, ...earlier, git(origin, "rev-parse", "refs/heads/main")]) expect(isAncestor(sha, head)).toBe(true)
  })

  it("opens no worktree, before any build, when this machine's commits conflict with the PR's head on GitHub", async () => {
    const { local } = diverge(["b.txt", "theirs\n"], ["b.txt", "ours\n"])

    await expect(open()).rejects.toThrow(/fl0\/t-1 has commits GitHub lacks that conflict with the pull request's head there/)

    // The unpublished work is still on the branch for a person to sort out.
    expect(git(repo, "rev-parse", "fl0/t-1")).toBe(local)
  })

  it("leaves the no-rewrite rule out for an agent whose Flow has a rebase in progress, and names the rebase", async () => {
    commit("a.txt", "main's a\n", "Someone else's change to a.txt")
    git(repo, "checkout", "-q", "-b", "topic", "origin/fl0/t-1")
    expect(() => git(repo, "-c", `user.name=${APP.name}`, "-c", `user.email=${APP.email}`, "rebase", "-q", "main")).toThrow()

    const note = await workspaceNote(repo)

    expect(note).not.toMatch(/Never rebase/)
    expect(note).toContain("A rebase is in progress")
    expect(note).toMatch(/screenshots/)
  })

  it("opens no worktree when the PR moved on GitHub while a kept worktree was mid-merge: the push would be rejected after the build", async () => {
    commit("a.txt", "main's a\n", "Someone else's change to a.txt")
    git(repo, "push", "-q", "origin", "main")
    const worktrees = new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, fetchEnv: async () => ({}), identity: async () => APP })
    await worktrees.close(await worktrees.open({ runId: "abcdef123456", flow, trigger: { key: "T-1" } }))
    const other = join(dir, "other")
    git(dir, "clone", "-q", "--branch", "fl0/t-1", origin, other)
    git(other, "-c", `user.name=${APP.name}`, "-c", `user.email=${APP.email}`, "commit", "-q", "--allow-empty", "-m", "pushed from elsewhere")
    git(other, "push", "-q", "origin", "fl0/t-1")

    await expect(worktrees.open({ runId: "123456abcdef", flow, trigger: { key: "T-1" } })).rejects.toThrow(/fl0\/t-1 doesn't contain the pull request's head on GitHub/)
  })

  it("merges the base into a kept worktree with unsaved work on a file main changed, and leaves the clash marked for the agent", async () => {
    const worktrees = new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, fetchEnv: async () => ({}), identity: async () => APP })
    const first = await worktrees.open({ runId: "abcdef123456", flow, trigger: { key: "T-1" } })
    // Unsaved work on a file main then changes: git alone won't merge over it, so fl0 sets it aside and puts it back as a diff.
    writeFileSync(join(first.path, "README.md"), "unsaved\n")
    expect(await worktrees.close(first)).toMatchObject({ removed: false })
    commit("README.md", "one\ntwo\nthree\n", "Main moves again")
    git(repo, "push", "-q", "origin", "main")

    await worktrees.open({ runId: "123456abcdef", flow, trigger: { key: "T-1" } })

    const main = git(origin, "rev-parse", "refs/heads/main")
    expect(git(first.path, "merge-base", main, "HEAD")).toBe(main)
    expect(readFileSync(join(first.path, "README.md"), "utf8")).toMatch(/<<<<<<<[\s\S]*unsaved[\s\S]*>>>>>>>/)
  })

  it("stops before the build when the App can't be asked who commits, instead of leaving the branch without main", async () => {
    const worktrees = new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, fetchEnv: async () => ({}), identity: async () => { throw new Error("GitHub said 502") } })

    await expect(worktrees.open({ runId: "abcdef123456", flow, trigger: { key: "T-1" } })).rejects.toThrow("couldn't ask who fl0/t-1's commits are by, so it can't be brought up to date: GitHub said 502")

    expect(git(repo, "worktree", "list")).not.toMatch(/fl0-t-1/)
  })
})
