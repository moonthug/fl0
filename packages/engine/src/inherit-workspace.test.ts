import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Engine } from "./engine.ts"
import { MemoryEventLog, type Stamped } from "./events.ts"
import { basicExecutors } from "./executors/basic.ts"
import { SubflowExecutor } from "./executors/subflow.ts"
import { FlowWorkspaces, SharedFolder, type Workspace } from "./workspaces.ts"
import { GitWorktrees } from "./workspaces/git-worktrees.ts"

const at = { x: 0, y: 0 }
const start = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
const script = (id: string, sh: string, ...args: string[]) => ({ id, type: "script", label: id, cmd: ["sh", "-c", sh, ...args], timeoutSec: 30, ...at })
const subflow = (flowId: string) => ({ id: "sub", type: "subflow", label: "Sub", flow: flowId, ...at })

function flow(id: string, workspace: unknown, nodes: ({ id: string } & Record<string, unknown>)[]) {
  const all = [start, ...nodes]
  const edges = all.slice(1).map((n, i) => ({ id: `e${i}`, from: { node: all[i]!.id, port: "out" }, to: { node: n.id, port: "in" } }))

  return Flow.parse({ id, name: id, version: 1, policy: { budgetUsd: 5 }, workspace, nodes: all, edges })
}

const INHERIT = { type: "inherit" }
const WORKTREE = { type: "worktree", branch: "fl0/{{trigger.key}}" }

// A parent Run on its own worktree, and child Runs that work in it; real git against a bare origin.
describe("a child Run that inherits its parent's workspace", () => {
  const before = { ...process.env }
  let dir: string
  let repo: string
  let log: MemoryEventLog
  let all: Stamped[]
  let engine: Engine
  let flows: Record<string, Flow>
  let closed: Workspace[]
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-inherit-"))
    writeFileSync(join(dir, "gitconfig"), "[user]\n\tname = Sam Person\n\temail = sam@example.invalid\n[init]\n\tdefaultBranch = main\n")
    process.env.GIT_CONFIG_GLOBAL = join(dir, "gitconfig")
    process.env.GIT_CONFIG_NOSYSTEM = "1"
    const origin = join(dir, "origin.git")
    repo = join(dir, "repo")
    git(dir, "init", "-q", "--bare", origin)
    git(dir, "clone", "-q", origin, repo)
    git(repo, "commit", "-q", "--allow-empty", "-m", "first")
    git(repo, "push", "-q", "origin", "main")

    log = new MemoryEventLog()
    all = []
    const append = log.append.bind(log)
    log.append = event => {
      const stamped = append(event)
      all.push(stamped)

      return stamped
    }
    flows = {}
    closed = []
    const kinds = new FlowWorkspaces({ shared: new SharedFolder(repo), worktree: new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false, fetchEnv: async () => ({}) }) })
    const workspaces = { open: kinds.open.bind(kinds), close: (w: Workspace) => (closed.push(w), kinds.close(w)) }
    const subflow = new SubflowExecutor({ flows: id => flows[id], engine: () => engine, log })
    engine = new Engine({ log, executors: { ...basicExecutors, subflow }, workspaces })
  })
  afterEach(() => {
    for (const name of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]) delete process.env[name]
    Object.assign(process.env, before)
    rmSync(dir, { recursive: true, force: true })
  })

  const run = async (parent: Flow, ...children: Flow[]) => {
    for (const f of [parent, ...children]) flows[f.id] = f
    const runId = engine.start(parent, { key: "T-1" })

    return { runId, outcome: await engine.run(runId) }
  }
  const child = () => all.find(e => e.kind === "run.started" && e.parent)!.runId
  const of = <K extends Stamped["kind"]>(runId: string, kind: K) => log.read(runId).filter((e): e is Extract<Stamped, { kind: K }> => e.kind === kind)
  const opened = (runId: string) => of(runId, "workspace.opened")[0]!.workspace
  const output = (runId: string, nodeId: string) => of(runId, "node.finished").find(e => e.nodeId === nodeId)?.output as { stdout: string } | undefined

  it("commits on the parent's branch in the parent's worktree, which the parent then sees, and only the parent closes it", async () => {
    const commit = flow("commit", INHERIT, [script("write", "echo hi > child.txt && git add child.txt && git -c user.name=a -c user.email=a@b.c commit -q -m 'from the child' && echo \"$0\"", "{{run.branch}}")])
    const parent = flow("parent", WORKTREE, [subflow("commit"), script("look", "git log -1 --format=%s")])

    const { runId, outcome } = await run(parent, commit)

    expect(outcome.status).toBe("succeeded")
    const kid = child()
    expect(opened(kid)).toEqual(opened(runId))
    expect(of(kid, "workspace.opened")[0]).toMatchObject({ inherited: true })
    expect(output(kid, "write")?.stdout.trim()).toBe("fl0/t-1")
    expect(output(runId, "look")?.stdout.trim()).toBe("from the child")
    expect([...of(kid, "workspace.removed"), ...of(kid, "workspace.kept")]).toEqual([])
    expect(closed).toHaveLength(1)
  })

  it("leaves the worktree to the parent when the child fails", async () => {
    const fail = flow("fail", INHERIT, [script("boom", "exit 1")])
    const parent = flow("parent", WORKTREE, [subflow("fail")])

    const { runId } = await run(parent, fail)

    const kid = child()
    expect(of(kid, "run.finished")[0]?.status).toBe("failed")
    expect([...of(kid, "workspace.removed"), ...of(kid, "workspace.kept")]).toEqual([])
    expect(closed).toHaveLength(1)
    // The parent's close comes after the child has finished.
    const kidDone = all.findIndex(e => e.kind === "run.finished" && e.runId === kid)
    const parentClose = all.findIndex(e => (e.kind === "workspace.removed" || e.kind === "workspace.kept") && e.runId === runId)
    expect(parentClose).toBeGreaterThan(kidDone)
  })

  it("leaves the worktree alone when the child is stopped", async () => {
    const ask = flow("ask", INHERIT, [{ id: "who", type: "human", label: "Who", channels: [{ type: "ui" }], question: "?", timeoutMin: 1, ...at }])
    const parent = flow("parent", WORKTREE, [subflow("ask")])

    const { runId } = await run(parent, ask)

    const kid = child()
    expect(of(kid, "run.finished")[0]?.status).toBe("stopped")
    expect([...of(kid, "workspace.removed"), ...of(kid, "workspace.kept")]).toEqual([])
    expect(closed.map(w => w.path)).toEqual([opened(runId).path])
  })

  it("fails at the start, naming the cause, when it is run on its own", async () => {
    const alone = flow("alone", INHERIT, [script("x", "true")])

    const { outcome } = await run(alone)

    expect(outcome.status).toBe("failed")
    expect(of(all[0]!.runId, "run.finished")[0]?.reason).toMatch(/inherit.*no parent/)
    expect(closed).toEqual([])
  })
})
