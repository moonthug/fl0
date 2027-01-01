import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type GhResult, type GithubOptions, createGithub } from "@fl0/adapters"
import { Engine, GitWorktrees, MemoryEventLog, StoreExecutor, basicExecutors, commitAs } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const GITHUB_URL = "https://github.com/acme/widgets.git"
const at = { x: 0, y: 0 }
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
const ok = (value: unknown): GhResult => ({ exitCode: 0, stdout: JSON.stringify(value), stderr: "" })

// A run that commits in its worktree and pushes through the github adapter, as fl0-ticket-to-pr does.
const flow = Flow.parse({
  id: "push-cleanup", name: "Push cleanup", version: 1, policy: { budgetUsd: 1 },
  workspace: { type: "worktree", branch: "fl0/{{trigger.key}}" },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
    { id: "work", type: "script", label: "Work", cmd: ["sh", "-c", "echo done > work.txt && git add work.txt && git commit -qm work"], ...at },
    { id: "push", type: "store", label: "Push", adapter: "github", op: "push", args: { path: "{{run.workspace}}", branch: "{{run.branch}}" }, ...at },
  ],
  edges: [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }, { id: "w-p", from: { node: "work", port: "out" }, to: { node: "push", port: "in" } }],
})

describe("a run that pushes as fl0's GitHub App", { timeout: 60_000 }, () => {
  let dir: string, repo: string, remote: string

  // A main checkout whose origin names the GitHub repo; git calls reach a local bare repo in its place.
  beforeEach(() => {
    for (const name of ["FL0_GITHUB_SIGN_COMMITS", "FL0_GITHUB_ACCOUNT", "FL0_GITHUB_APP_ID", "FL0_GITHUB_APP_KEY", "FL0_GITHUB_APP_INSTALLATION"]) vi.stubEnv(name, "")
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fl0-push-cleanup-")))
    repo = join(dir, "repo")
    remote = join(dir, "remote.git")
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote])
    execFileSync("git", ["init", "-q", "-b", "main", repo])
    for (const [key, value] of [["user.name", "fl0 test"], ["user.email", "test@example.invalid"]]) git(repo, "config", key!, value!)
    writeFileSync(join(repo, "README.md"), "temp repo\n")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "init")
    git(repo, "remote", "add", "origin", GITHUB_URL)
    git(repo, "push", "-q", remote, "main:main")
    git(repo, "update-ref", "refs/remotes/origin/main", "main")
  })
  afterEach(() => {
    commitAs(undefined)
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  it("has its worktree removed once the run ends, because the push counts as pushed", async () => {
    const app = { token: async () => "ghs_test", identity: async () => ({ name: "fl0-app[bot]", email: "1+fl0-app[bot]@users.noreply.github.com" }) }
    const github = createGithub({
      repo: "acme/widgets",
      app: app as unknown as NonNullable<GithubOptions["app"]>,
      gh: async args => (args[0] === "repo" ? ok({ nameWithOwner: "acme/widgets", defaultBranchRef: { name: "main" } }) : { exitCode: 1, stdout: "", stderr: "unstubbed" }),
      git: async (args, env) => {
        try {
          const stdout = execFileSync("git", args.map(a => (a === GITHUB_URL ? remote : a)), { env: { ...process.env, ...env }, encoding: "utf8", stdio: "pipe" })

          return { exitCode: 0, stdout, stderr: "" }
        } catch (err: any) {
          return { exitCode: err.status ?? 1, stdout: "", stderr: String(err.stderr) }
        }
      },
    })
    const log = new MemoryEventLog()
    const workspaces = new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, identity: app.identity })
    // As makeEngine does: the Run's commits are the App's.
    commitAs(app.identity)
    const engine = new Engine({ log, workspaces, executors: { ...basicExecutors, store: new StoreExecutor({ github }) } })
    const runId = engine.start(flow, { key: "FL0-98" })

    expect(await engine.run(runId)).toMatchObject({ status: "succeeded" })
    const events = log.read(runId)
    const opened = events.find(e => e.kind === "workspace.opened")
    expect(git(remote, "log", "-1", "--format=%s", "fl0/fl0-98")).toBe("work")
    expect(events.find(e => e.kind === "workspace.kept")).toBeUndefined()
    expect(events.some(e => e.kind === "workspace.removed")).toBe(true)
    expect(existsSync((opened as { workspace: { path: string } }).workspace.path)).toBe(false)
  })
})
