import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, RunAnswers, RunChanges, RunLeases, RunStops, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, SharedFolder, basicExecutors, type NodeResult } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { formatApplied, formatLimits, limitRun, readLimits, runsWithSpend } from "./limits.ts"
import { HumanWaits } from "./waiting.ts"
import { engineRuns } from "./watch.ts"

const at = { x: 0, y: 0 }
// start → n1 → … → n4, script nodes that each cost $1, under a $2 Run budget.
const chain = Flow.parse({
  id: "chain",
  name: "Chain",
  version: 1,
  policy: { budgetUsd: 2 },
  nodes: [
    { type: "trigger", id: "start", label: "Start", source: "manual", ...at },
    ...[1, 2, 3, 4].map(i => ({ type: "script", id: `n${i}`, label: `N${i}`, cmd: ["true"], ...(i === 1 && { retry: { maxAttempts: 3, on: ["script"] } }), ...at })),
  ],
  edges: [1, 2, 3, 4].map(i => ({ id: `e${i}`, from: { node: i === 1 ? "start" : `n${i - 1}`, port: "out" }, to: { node: `n${i}`, port: "in" } })),
})
const load = async () => chain

describe("fl0 limit", () => {
  let dbPath: string
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-limit-"))
    dbPath = join(dir, "fl0.db")
  })

  // Each script costs $1; n2 waits for the gate, so a test can change the limits while the Run goes.
  function engineOn(gate?: Promise<void>) {
    const log = new SqliteEventLog(openDb(dbPath))
    const script = { run: async (node: { id: string }): Promise<NodeResult> => {
      if (node.id === "n2") await gate

      return { kind: "finished", output: {}, costUsd: 1 }
    } }
    const engine = new Engine({ log, executors: { ...basicExecutors, script }, workspaces: new SharedFolder(dir), sleep: async () => {} })

    return { log, engine }
  }
  const waitsOn = (engine: Engine, log: SqliteEventLog, owner: string) => {
    const db = openDb(dbPath)

    return new HumanWaits({ engine, log, load, leases: new RunLeases(db, owner), answers: new RunAnswers(db), stops: new RunStops(db), changes: new RunChanges(db) })
  }
  const limitsEvents = (log: SqliteEventLog, runId: string) => log.read(runId).filter(e => e.kind === "run.limits")

  it("has the process driving a Run apply a new budget on its next tick, and the Run goes past its old one", async () => {
    let open!: () => void
    const { log, engine } = engineOn(new Promise<void>(resolve => (open = resolve)))
    const driver = waitsOn(engine, log, "watch:a")
    const other = waitsOn(new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) }), log, "serve:b")
    const runId = engine.start(chain, {})
    const done = driver.track(runId, engine.run(runId, driver.signal(runId)))
    await vi.waitFor(() => expect(log.read(runId).some(e => e.kind === "node.started" && e.nodeId === "n2")).toBe(true))

    const limited = await limitRun(openDb(dbPath), log, load, runId.slice(0, 8), { budgetUsd: 10 }, "alice")

    expect(limited).toMatchObject({ kind: "queued", owner: "watch:a" })
    await other.tick()
    expect(limitsEvents(log, runId)).toEqual([])
    await driver.tick()
    expect(limitsEvents(log, runId)).toMatchObject([{ budgetUsd: 10, by: "alice" }])
    open()
    await done
    expect(log.runs().find(r => r.id === runId)).toMatchObject({ status: "succeeded" })
    expect(log.read(runId).filter(e => e.kind === "node.finished" && e.nodeId !== "start")).toHaveLength(4)
    await Promise.all([driver.close(), other.close()])
  })

  it("re-checks a change when it is taken, and applies nothing the Run has since spent past", async () => {
    let open!: () => void
    const { log, engine } = engineOn(new Promise<void>(resolve => (open = resolve)))
    const driver = waitsOn(engine, log, "watch:a")
    const runId = engine.start(chain, {})
    const done = driver.track(runId, engine.run(runId, driver.signal(runId)))
    await vi.waitFor(() => expect(log.read(runId).some(e => e.kind === "node.started" && e.nodeId === "n2")).toBe(true))
    // Asked when nothing was spent; by the time it is taken, n1 has spent $1.
    new RunChanges(openDb(dbPath)).request(runId, { budgetUsd: 0.5, by: "alice" })
    new RunChanges(openDb(dbPath)).request(runId, { budgetUsd: 3, by: "bob" })
    const error = vi.spyOn(console, "error").mockImplementation(() => {})

    await driver.tick()

    expect(limitsEvents(log, runId)).toMatchObject([{ budgetUsd: 3, by: "bob" }])
    expect(error).toHaveBeenCalledWith(expect.stringContaining("limits from alice not applied"))
    open()
    await done
    await driver.close()
  })

  it("applies a change itself to a Run nobody holds, and gives the lease back", async () => {
    const { log, engine } = engineOn()
    const runId = engine.start(chain, {})
    log.append({ kind: "node.finished", runId, nodeId: "n1", output: {}, costUsd: 1.2 })

    const limited = await limitRun(openDb(dbPath), log, load, runId, { budgetUsd: 25, nodes: { n1: { maxAttempts: 5 } } }, "alice")

    expect(limited).toMatchObject({ kind: "applied", runId, spentUsd: 1.2 })
    expect(limitsEvents(log, runId)).toMatchObject([{ budgetUsd: 25, nodes: { n1: { maxAttempts: 5 } }, by: "alice" }])
    expect(new RunLeases(openDb(dbPath), "anyone").holder(runId)).toBeUndefined()
    if (limited.kind !== "applied") throw new Error("not applied")
    expect(formatApplied(limited)).toBe(`run ${runId.slice(0, 8)}: budget $2 → $25, n1 attempts 3 → 5 ($1.20 spent)`)
  })

  it("refuses a budget below what the Run has spent", async () => {
    const { log, engine } = engineOn()
    const runId = engine.start(chain, {})
    log.append({ kind: "node.finished", runId, nodeId: "n1", output: {}, costUsd: 1.5 })

    expect(await limitRun(openDb(dbPath), log, load, runId, { budgetUsd: 1 }, "alice")).toMatchObject({ kind: "refused", reason: expect.stringContaining("below the $1.50 the Run has spent") })
  })

  it("refuses a Node the Run's Flow version doesn't have, and a value that isn't a positive number", async () => {
    const { log, engine } = engineOn()
    const runId = engine.start(chain, {})

    expect(await limitRun(openDb(dbPath), log, load, runId, { nodes: { build: { budgetUsd: 8 } } }, "alice")).toMatchObject({ kind: "refused", reason: expect.stringContaining("no Node build") })
    expect(await limitRun(openDb(dbPath), log, load, runId, { nodes: { n1: { maxAttempts: 1.5 } } }, "alice")).toMatchObject({ kind: "refused" })
    expect(await limitRun(openDb(dbPath), log, load, runId, { budgetUsd: -1 }, "alice")).toMatchObject({ kind: "refused" })
    expect(await limitRun(openDb(dbPath), log, load, runId, {}, "alice")).toMatchObject({ kind: "refused", reason: expect.stringContaining("nothing to change") })
    expect(limitsEvents(log, runId)).toEqual([])
  })

  it("refuses a Run that has finished, pointing at fl0 retry", async () => {
    const { log, engine } = engineOn()
    const runId = engine.start(chain, {})
    log.append({ kind: "run.finished", runId, status: "failed", reason: "run budget of $2 spent" })

    const limited = await limitRun(openDb(dbPath), log, load, runId, { budgetUsd: 25 }, "alice")

    expect(limited).toMatchObject({ kind: "finished", status: "failed" })
  })

  it("refuses a run id it doesn't know, and a prefix that is short or matches two Runs", async () => {
    const { log, engine } = engineOn()
    const runId = engine.start(chain, {})

    expect(await limitRun(openDb(dbPath), log, load, "nope", { budgetUsd: 25 }, "alice")).toMatchObject({ kind: "unknown" })
    expect(await limitRun(openDb(dbPath), log, load, runId.slice(0, 4), { budgetUsd: 25 }, "alice")).toMatchObject({ kind: "unknown" })
    log.append({ kind: "run.started", runId: `${runId.slice(0, 8)}-twin`, flowId: "chain", flowVersion: 1, trigger: {} } as never)
    expect(await limitRun(openDb(dbPath), log, load, runId.slice(0, 8), { budgetUsd: 25 }, "alice")).toMatchObject({ kind: "ambiguous" })
  })

  it("shows the limits in force, the Flow's, and who set them", async () => {
    const { log, engine } = engineOn()
    const runId = engine.start(chain, {})
    log.append({ kind: "run.limits", runId, budgetUsd: 25, by: "sam" })
    log.append({ kind: "run.limits", runId, nodes: { n1: { maxAttempts: 5 } }, by: "kim" })

    const limits = await readLimits(log, load, runId.slice(0, 8))

    expect(limits).toMatchObject({
      kind: "found",
      limits: { runId, spentUsd: 0, budget: { usd: 25, flowUsd: 2, by: "sam" }, nodes: { n1: { maxAttempts: 5, flow: { maxAttempts: 3 }, by: "kim" } } },
    })
    if (limits.kind !== "found") throw new Error("not found")
    const lines = formatLimits(limits.limits).split("\n")
    expect(lines[0]).toMatch(/^budget {3}\$25 {12}\(Flow: \$2, set by sam \d\d:\d\d\)$/)
    expect(lines[1]).toMatch(/^n1 {7}5 attempts {5}\(Flow: -, 3; attempts set by kim \d\d:\d\d\)$/)
  })

  it("gives each Node field its own source: the Flow, fl0.yaml or a person", async () => {
    const { log, engine } = engineOn()
    const runId = engine.start(chain, {})
    log.append({ kind: "run.limits", runId, budgetUsd: 30, nodes: { n1: { maxAttempts: 4 } }, by: "fl0.yaml" })
    log.append({ kind: "run.limits", runId, nodes: { n2: { maxAttempts: 2 } }, by: "kim" })

    const limits = await readLimits(log, load, runId)
    if (limits.kind !== "found") throw new Error("not found")

    expect(limits.limits.budget).toMatchObject({ usd: 30, by: "fl0.yaml" })
    expect(limits.limits.nodes.n1!.set).toEqual({ maxAttempts: { by: "fl0.yaml", at: expect.any(String) } })
    expect(limits.limits.nodes.n2!.set).toEqual({ maxAttempts: { by: "kim", at: expect.any(String) } })
    const lines = formatLimits(limits.limits).split("\n")
    expect(lines[0]).toMatch(/\(Flow: \$2, from fl0\.yaml\)$/)
    expect(lines[1]).toMatch(/\(Flow: -, 3; attempts from fl0\.yaml\)$/)
    expect(lines[2]).toMatch(/\(Flow: -, -; attempts set by kim \d\d:\d\d\)$/)
  })

  it("starts a watcher's Run under fl0.yaml's limits for its Flow, which it runs to", async () => {
    const { log, engine } = engineOn()
    const waits = waitsOn(engine, log, "watch")
    const start = engineRuns(engine, waits, new FlowVersions(openDb(dbPath)), () => {}, { log, limits: { chain: { budgetUsd: 3, nodes: { n1: { maxAttempts: 4 }, gone: { maxAttempts: 2 } } } } })

    const { runId, done } = start(chain, {}, new AbortController().signal)
    await done

    const events = log.read(runId)
    expect(events[0]!.kind).toBe("run.started")
    expect(events[1]).toEqual(expect.objectContaining({ kind: "run.limits", budgetUsd: 3, nodes: { n1: { maxAttempts: 4 } }, by: "fl0.yaml" }))
    expect(events.filter(e => e.kind === "node.finished").map(e => e.nodeId)).toEqual(["start", "n1", "n2", "n3"])
    expect(events.at(-1)).toMatchObject({ kind: "run.finished", status: "stopped", reason: expect.stringContaining("$3") })
  })

  it("starts a Run of a Flow fl0.yaml doesn't name with no run.limits event", async () => {
    const { log, engine } = engineOn()
    const start = engineRuns(engine, waitsOn(engine, log, "watch"), new FlowVersions(openDb(dbPath)), () => {}, { log, limits: { other: { budgetUsd: 3 } } })

    const { runId, done } = start(chain, {}, new AbortController().signal)
    await done

    expect(log.read(runId).some(e => e.kind === "run.limits")).toBe(false)
  })
})

describe("the Runs list's spend", () => {
  it("gives each Run what it spent, the budget in force and the Flow's own, loading each Flow version once", async () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    const start = (runId: string) => log.append({ kind: "run.started", runId, flowId: "chain", flowVersion: 1, flowHash: "h1", trigger: {} })
    start("raised")
    log.append({ kind: "node.finished", runId: "raised", nodeId: "n1", output: {}, costUsd: 1.5 })
    log.append({ kind: "run.limits", runId: "raised", budgetUsd: 5, by: "sam" })
    start("own")
    const loader = vi.fn(load)

    expect(await runsWithSpend(log, loader)).toEqual([
      expect.objectContaining({ id: "own", spentUsd: 0, budgetUsd: 2, flowBudgetUsd: 2 }),
      expect.objectContaining({ id: "raised", spentUsd: 1.5, budgetUsd: 5, flowBudgetUsd: 2 }),
    ])
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it("loads the Flow of each Run that has no hash, as each may have recorded a different graph at the same version", async () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "a", flowId: "chain", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.started", runId: "b", flowId: "chain", flowVersion: 1, trigger: {} })
    const budgets: Record<string, number> = { a: 2, b: 7 }
    const loader = async (_f: string, _v: number, runId: string) => ({ ...chain, policy: { ...chain.policy, budgetUsd: budgets[runId]! } })

    const runs = await runsWithSpend(log, loader)
    expect(runs.find(r => r.id === "a")).toMatchObject({ budgetUsd: 2, flowBudgetUsd: 2 })
    expect(runs.find(r => r.id === "b")).toMatchObject({ budgetUsd: 7, flowBudgetUsd: 7 })
  })

  it("groups why a Run ended as the Flow stats do, and leaves it out for one with no reason", async () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    const ended = (runId: string, reason?: string) => {
      log.append({ kind: "run.started", runId, flowId: "chain", flowVersion: 1, flowHash: "h1", trigger: {} })
      log.append({ kind: "run.finished", runId, status: reason ? "failed" : "succeeded", ...(reason && { reason }) })
    }
    ended("spent", "run budget of $5 spent")
    ended("broke", "n1: exit 1")
    ended("fine")

    const runs = await runsWithSpend(log, load)
    expect(Object.fromEntries(runs.map(r => [r.id, r.ending]))).toEqual({ spent: "budget spent", broke: "n1 failed", fine: undefined })
  })

  it("still lists a Run whose Flow version can't be found, with its spend and no budget", async () => {
    const log = new SqliteEventLog(openDb(":memory:"))
    log.append({ kind: "run.started", runId: "lost", flowId: "gone", flowVersion: 9, trigger: {} })

    const [run] = await runsWithSpend(log, async () => undefined)
    expect(run).toMatchObject({ id: "lost", spentUsd: 0 })
    expect(run).not.toHaveProperty("budgetUsd")
  })
})
