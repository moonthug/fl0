import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RunLeases, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, GitWorktrees, RunState, SharedFolder, basicExecutors, type NodeResult } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { formatRetry, readRetryable, retryRun } from "./retry.ts"
import { HumanWaits } from "./waiting.ts"

const at = { x: 0, y: 0 }
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()

// start → work, a script that notes where it ran and fails the first time; `dirty` leaves a change behind, so the worktree is kept.
function flowIn(dir: string, dirty: boolean) {
  const note = `pwd >> ${join(dir, "where")}`
  const script = `${dirty ? "echo wip > wip.txt && " : ""}${note} && { test -f ${join(dir, "again")} || { touch ${join(dir, "again")}; exit 1; }; }`

  return Flow.parse({
    id: "work", name: "Work", version: 1, policy: { budgetUsd: 5 }, workspace: { type: "worktree", branch: "fl0/{{trigger.key}}" },
    nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, { id: "work", type: "script", label: "Work", cmd: ["sh", "-c", script], ...at }],
    edges: [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }],
  })
}

describe("retrying a Run in its worktree", () => {
  let dir: string
  let repo: string
  let log: SqliteEventLog

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "fl0-retry-")))
    repo = join(dir, "repo")
    const remote = join(dir, "remote.git")
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote])
    execFileSync("git", ["init", "-q", "-b", "main", repo])
    for (const [key, value] of [["user.name", "fl0 test"], ["user.email", "test@example.invalid"]]) git(repo, "config", key!, value!)
    writeFileSync(join(repo, "README.md"), "temp repo\n")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "init")
    git(repo, "remote", "add", "origin", remote)
    git(repo, "push", "-q", "origin", "main")
    log = new SqliteEventLog(openDb(":memory:"))
  })

  async function failedRun(dirty: boolean) {
    const flow = flowIn(dir, dirty)
    const engine = new Engine({ log, executors: basicExecutors, workspaces: new GitWorktrees({ repo, root: join(dir, "worktrees"), install: false }) })
    const runId = engine.start(flow, { key: "FL0-7" })
    expect((await engine.run(runId)).status).toBe("failed")
    const waits = new HumanWaits({ engine, log, load: async () => flow })

    return { runId, waits, load: async () => flow }
  }

  const where = () => readFileSync(join(dir, "where"), "utf8").trim().split("\n")
  const opened = (runId: string) => log.read(runId).flatMap(e => (e.kind === "workspace.opened" ? [e.workspace] : []))

  it("carries on in the worktree it kept", async () => {
    const { runId, waits, load } = await failedRun(true)
    expect(log.read(runId).some(e => e.kind === "workspace.kept")).toBe(true)

    const retried = await retryRun(log, waits, load, runId, { by: "alex" })
    if (retried.kind !== "retrying") throw new Error(JSON.stringify(retried))
    await retried.done

    expect(log.runs()).toMatchObject([{ id: runId, status: "succeeded" }])
    const [first, second] = where()
    expect(second).toBe(first)
    expect(opened(runId)).toHaveLength(1)
  }, 30_000)

  it("opens a removed worktree again on the Run's branch", async () => {
    const { runId, waits, load } = await failedRun(false)
    expect(log.read(runId).some(e => e.kind === "workspace.removed")).toBe(true)

    const retried = await retryRun(log, waits, load, runId, { by: "alex" })
    if (retried.kind !== "retrying") throw new Error(JSON.stringify(retried))
    await retried.done

    expect(log.runs()).toMatchObject([{ id: runId, status: "succeeded" }])
    expect(opened(runId).map(w => (w.type === "worktree" ? w.branch : ""))).toEqual(["fl0/fl0-7", "fl0/fl0-7"])
  }, 30_000)

  it("says whether a Run can be retried, and refuses one that is going or unknown", async () => {
    const { runId, waits, load } = await failedRun(false)

    expect(await readRetryable(log, load, runId)).toMatchObject({ kind: "found", retryable: { ok: true, from: "work", kept: 1 } })
    expect(await retryRun(log, waits, load, "nope", { by: "alex" })).toEqual({ kind: "unknown" })

    log.append({ kind: "run.started", runId: "going-0001", flowId: "work", flowVersion: 1, trigger: {} })
    expect(await retryRun(log, waits, load, "going-0001", { by: "alex" })).toEqual({ kind: "refused", reason: "run going-00 is still running; there is nothing to retry yet" })
    expect(await retryRun(log, waits, async () => undefined, runId, { by: "alex" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("can't be found") })
    expect(await retryRun(log, waits, load, runId, { by: "alex", budgetUsd: -1 })).toMatchObject({ kind: "refused", reason: expect.stringContaining("isn't a positive number") })
  }, 30_000)
})

describe("reading how a Run stopped at an Edge's limit can be retried", () => {
  it("names the Edge, and starts where it led", async () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    const flow = Flow.parse({
      id: "work", name: "Work", version: 1, policy: { budgetUsd: 5 },
      nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, { id: "work", type: "script", label: "Work", cmd: ["true"], ...at }, { id: "check", type: "script", label: "Check", cmd: ["true"], ...at }],
      edges: [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }, { id: "w-c", from: { node: "work", port: "out" }, to: { node: "check", port: "in" } }, { id: "again", from: { node: "check", port: "out" }, to: { node: "work", port: "in" }, maxTraversals: 1 }],
    })
    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-retry-limit-"))) })
    const runId = engine.start(flow, {})
    expect(await engine.run(runId)).toEqual({ status: "stuck", reason: "again reached its limit of 1" })

    expect(await readRetryable(log, async () => flow, runId)).toMatchObject({ kind: "found", retryable: { ok: true, from: "work", limitEdge: "again" } })
  })
})

describe("two retries of one Run at once", () => {
  it("drives it once, refuses the other, and keeps the lease until the Run ends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-retry-twice-"))
    const db = openDb(join(dir, "fl0.db"))
    const log = new SqliteEventLog(db)
    const flow = Flow.parse({
      id: "work", name: "Work", version: 1, policy: { budgetUsd: 5 },
      nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }, { id: "work", type: "script", label: "Work", cmd: ["true"], ...at }],
      edges: [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }],
    })
    let runs = 0
    let release!: () => void
    const held = new Promise<void>(resolve => (release = resolve))
    const script = { run: async (): Promise<NodeResult> => (++runs === 1 ? { kind: "failed", reason: "broke" } : (await held, { kind: "finished", output: {}, costUsd: 0 })) }
    const engine = new Engine({ log, executors: { ...basicExecutors, script }, workspaces: new SharedFolder(dir) })
    const runId = engine.start(flow, {})
    expect((await engine.run(runId)).status).toBe("failed")
    const waits = new HumanWaits({ engine, log, load: async () => flow, leases: new RunLeases(db, "here") })
    const run = log.runs().find(r => r.id === runId)!

    const both = await Promise.all([waits.retry(run, { by: "alex" }), waits.retry(run, { by: "sam" })])

    expect(both.map(r => r.kind).sort()).toEqual(["refused", "retrying"])
    expect(new RunLeases(db, "anyone").holder(runId)).toBe("here")
    release()
    const going = both.find(r => r.kind === "retrying")
    if (going?.kind !== "retrying") throw new Error("no retry went ahead")
    await going.done
    expect(log.runs().find(r => r.id === runId)).toMatchObject({ status: "succeeded" })
    await waits.tick()
    expect(new RunLeases(db, "anyone").holder(runId)).toBeUndefined()
  })

  it("gives the lease back when the engine throws", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-retry-throw-"))
    const db = openDb(join(dir, "fl0.db"))
    const log = new SqliteEventLog(db)
    const flow = Flow.parse({ id: "work", name: "Work", version: 1, policy: { budgetUsd: 5 }, nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", ...at }], edges: [] })
    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const runId = engine.start(flow, {})
    await engine.run(runId)
    engine.retry = async () => {
      throw new Error("disk full")
    }
    const waits = new HumanWaits({ engine, log, load: async () => flow, leases: new RunLeases(db, "here") })

    await expect(waits.retry(log.runs()[0]!, { by: "alex" })).rejects.toThrow("disk full")
    expect(new RunLeases(db, "anyone").holder(runId)).toBeUndefined()
  })
})

describe("formatRetry", () => {
  it("says where the Run goes on from, any new budget, what it keeps and what it doesn't undo", () => {
    const text = formatRetry({ runId: "4eb6a602-0000", from: "code-review", kept: 6, budget: { before: 13, after: 20 } })

    expect(text.split("\n")[0]).toBe("run 4eb6a602: retrying from code-review · budget $13 → $20 · 6 Nodes kept")
    expect(text).toContain("A store Node from code-review onward acts again")
  })

  it("says why it goes on from a Decision whose loop Edge ran out", () => {
    const text = formatRetry({ runId: "4eb6a602-0000", from: "verdict", kept: 6, budget: { before: 13, after: 13 }, spentEdge: "reviews-fail" })

    expect(text.split("\n")[1]).toBe("From verdict: reviews-fail ran out of rounds there, and Edge counts start again from 0.")
  })
})

describe("what a retry from each Node keeps", () => {
  const node = (id: string, type = "script") => ({ id, type, label: id, ...(type === "trigger" ? { source: "manual" } : { cmd: ["true"] }), ...at })
  const flow = {
    id: "keep", name: "Keep", version: 1, policy: { budgetUsd: 5 },
    nodes: [node("start", "trigger"), node("a"), node("b"), node("c")],
    edges: [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "s-c", from: { node: "start", port: "out" }, to: { node: "c", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-a", from: { node: "b", port: "out" }, to: { node: "a", port: "in" } }],
  } as unknown as Flow
  const load = async () => flow

  // Appends the events, each as { kind, nodeId } or a whole event, and answers what GET /api/runs/:id/retry would give as keptBy, beside the engine's own count.
  async function kept(runId: string, events: Record<string, unknown>[]) {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId, flowId: "keep", flowVersion: 1, trigger: {} })
    for (const e of events) log.append({ runId, ...e } as never)
    const found = await readRetryable(log, load, runId)
    if (found.kind !== "found") throw new Error(JSON.stringify(found))
    const state = new RunState(flow, runId, log.read(runId))

    return { keptBy: found.keptBy, engine: Object.fromEntries([...state.startedNodes()].map(id => [id, state.keptCount(id)])) }
  }
  const ran = (nodeId: string) => [{ kind: "node.started", nodeId }, { kind: "node.finished", nodeId, output: {}, costUsd: 0 }]
  const failed = (nodeId: string) => [{ kind: "node.started", nodeId }, { kind: "node.failed", nodeId, reason: "broke", cause: "script", costUsd: 0 }]
  const end = { kind: "run.finished", status: "failed", reason: "b: broke" }

  it("cuts a loop at the Node's last pass, so its earlier passes stand", async () => {
    const { keptBy, engine } = await kept("r-keep-loop", [...ran("start"), ...ran("a"), ...ran("b"), { kind: "edge.taken", edgeId: "b-a", traversal: 1 }, ...ran("a"), ...failed("b"), end])

    expect(keptBy).toEqual(engine)
    expect(keptBy).toEqual({ start: 0, a: 1, b: 2 })
  })

  it("drops a parallel branch that finished after the Node it retries from started", async () => {
    const { keptBy, engine } = await kept("r-keep-par", [
      ...ran("start"), { kind: "node.started", nodeId: "a" }, { kind: "node.finished", nodeId: "a", output: {}, costUsd: 0 },
      { kind: "node.started", nodeId: "c" }, { kind: "node.started", nodeId: "b" },
      { kind: "node.finished", nodeId: "c", output: {}, costUsd: 0 }, { kind: "node.failed", nodeId: "b", reason: "broke", cause: "script", costUsd: 0 }, end,
    ])

    expect(keptBy).toEqual(engine)
    expect(keptBy.b).toBe(2)
  })

  it("counts from the log as an earlier retry left it", async () => {
    const { keptBy, engine } = await kept("r-keep-twice", [
      ...ran("start"), ...ran("a"), ...failed("b"), end,
      { kind: "run.retried", from: "a", by: "alex" }, ...ran("a"), ...failed("b"), end,
    ])

    expect(keptBy).toEqual(engine)
    expect(keptBy).toEqual({ start: 0, a: 1, b: 2 })
  })
})
