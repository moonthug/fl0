import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, RunLeases, SqliteEventLog, flowHash, openDb, schema } from "@fl0/db"
import { Engine, SharedFolder, basicExecutors, type Executor } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FlowFolder } from "./flows.ts"
import { startRun } from "./start-run.ts"
import { HumanWaits, childFlows, flowLoader, processWaits } from "./waiting.ts"

const at = { x: 0, y: 0 }
const steps = Flow.parse({
  id: "steps",
  name: "Steps",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "start", label: "Start", source: "manual", ...at },
    { type: "script", id: "a", label: "A", cmd: ["node", "-e", "0"], ...at },
    { type: "script", id: "b", label: "B", cmd: ["node", "-e", "0"], ...at },
    { type: "script", id: "c", label: "C", cmd: ["node", "-e", "0"], ...at },
  ],
  edges: [
    { id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } },
    { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } },
    { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } },
  ],
})

const TTL = 30_000

describe("fl0 serve resuming runs after a restart", () => {
  let dir: string
  let dbPath: string
  let log: SqliteEventLog
  let versions: FlowVersions
  let calls: string[]
  // Called when b first starts, where the first process dies or is told to stop.
  let midB: () => void
  let reached: Promise<void>
  let died: boolean
  const closers: (() => Promise<void>)[] = []

  // Counts every script call; b's first call hangs until its signal aborts, as a killed child would.
  const script: Executor<"script"> = {
    run: async (n, _ctx, signal) => {
      calls.push(n.id)
      if (n.id === "b" && !died) {
        died = true
        midB()
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))

        return { kind: "failed", reason: "killed" }
      }

      return { kind: "finished", output: { exitCode: 0 } }
    },
  }
  const engineOn = () => new Engine({ log, executors: { ...basicExecutors, script }, workspaces: new SharedFolder(dir) })
  const load = async () => steps
  const leasesOf = (owner: string, now: () => number = Date.now) => new RunLeases(openDb(dbPath), owner, TTL, now)
  const waitsOn = (deps: Partial<ConstructorParameters<typeof HumanWaits>[0]> = {}) => {
    const waits = new HumanWaits({ engine: engineOn(), log, load, leases: leasesOf("serve:next"), resumeLost: true, ...deps })
    closers.push(() => waits.close())

    return waits
  }
  const status = (runId: string) => log.runs().find(r => r.id === runId)?.status
  const starts = (runId: string) => log.read(runId).flatMap(e => (e.kind === "node.started" ? [e.nodeId] : []))

  // A run whose process died mid-b: its engine never comes back, and its lease has lapsed.
  // A legacy one starts as fl0 did before ADR 0018: its history row has no hash, and its run.started names no graph.
  const killedMidB = async (flow = steps, legacy = false) => {
    if (legacy) openDb(dbPath).insert(schema.flows).values({ id: flow.id, version: flow.version, graph: flow, savedAt: "2026-01-01T00:00:00.000Z", source: "run" }).run()
    const runId = legacy ? engineOn().start(flow, {}) : startRun(engineOn(), versions, flow, {})
    const gone = engineOn()
    gone.adopt(flow, runId)
    void gone.run(runId)
    await reached
    leasesOf("serve:gone", () => Date.now() - TTL - 1).acquire(runId)

    return runId
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-resume-"))
    dbPath = join(dir, "fl0.db")
    log = new SqliteEventLog(openDb(dbPath))
    versions = new FlowVersions(openDb(dbPath))
    calls = []
    died = false
    reached = new Promise(resolve => (midB = resolve))
  })
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close()
  })

  it("finishes a run whose process died mid-node, repeating only that node", async () => {
    const runId = await killedMidB()

    await waitsOn().resume()

    await vi.waitFor(() => expect(status(runId)).toBe("succeeded"))
    expect(starts(runId)).toEqual(["start", "a", "b", "b", "c"])
    expect(calls).toEqual(["a", "b", "b", "c"])
    expect(leasesOf("x").holder(runId)).toBeUndefined()
  })

  it("goes on with the Flow version the run started on, though the file has moved on", async () => {
    const runId = await killedMidB()
    // The file now ends after a, at version 2.
    const moved = { ...steps, version: 2, nodes: steps.nodes.slice(0, 2), edges: steps.edges.slice(0, 1) }
    mkdirSync(join(dir, "flows"))
    writeFileSync(join(dir, "flows/steps.json"), JSON.stringify(moved))
    versions.see(Flow.parse(moved), { source: "file" })

    await waitsOn({ load: flowLoader(versions, new FlowFolder(join(dir, "flows"))) }).resume()

    await vi.waitFor(() => expect(status(runId)).toBe("succeeded"))
    expect(starts(runId)).toEqual(["start", "a", "b", "b", "c"])
  })

  // The file now ends after a, though it still says version 1.
  const editedInPlace = () => {
    const edited = Flow.parse({ ...steps, nodes: steps.nodes.slice(0, 2), edges: steps.edges.slice(0, 1) })
    mkdirSync(join(dir, "flows"), { recursive: true })
    writeFileSync(join(dir, "flows", "steps.json"), JSON.stringify(edited))

    return edited
  }

  it("goes on with the graph an old Run started on, though the file was edited under the same version", async () => {
    const runId = await killedMidB(steps, true)
    expect(log.read(runId)[0]).not.toHaveProperty("flowHash")
    versions.see(editedInPlace(), { source: "file" })
    expect(versions.list("steps")).toHaveLength(2)

    await waitsOn({ load: flowLoader(versions, new FlowFolder(join(dir, "flows"))) }).resume()

    await vi.waitFor(() => expect(status(runId)).toBe("succeeded"))
    expect(starts(runId)).toEqual(["start", "a", "b", "b", "c"])
  })

  it("names a new Run's graph by hash, and goes on with it by that hash when another graph was seen first under its version", async () => {
    versions.see(editedInPlace(), { source: "file" })
    const runId = await killedMidB()
    expect(log.read(runId)[0]).toMatchObject({ kind: "run.started", flowHash: flowHash(steps) })
    expect(versions.forRun(runId)).toBeUndefined()

    await waitsOn({ load: flowLoader(versions, new FlowFolder(join(dir, "flows"))) }).resume()

    await vi.waitFor(() => expect(status(runId)).toBe("succeeded"))
    expect(starts(runId)).toEqual(["start", "a", "b", "b", "c"])
  })

  it("starts a subflow's child Run on the file's graph, named by its hash, and goes on with that graph though another was seen first under its version", async () => {
    const ended = (label: string) =>
      Flow.parse({ ...steps, nodes: [...steps.nodes, { type: "end", id: "end", label, ...at }], edges: [...steps.edges, { id: "c-end", from: { node: "c", port: "out" }, to: { node: "end", port: "in" } }] })
    const first = ended("End")
    const edited = ended("Done")
    versions.see(first, { source: "file" })
    mkdirSync(join(dir, "flows"), { recursive: true })
    writeFileSync(join(dir, "flows", "steps.json"), JSON.stringify(edited))
    const child = childFlows(versions, new FlowFolder(join(dir, "flows")))

    const started = await child.flows("steps")
    expect(started).toEqual(edited)
    const hash = child.hashOf(started!)
    expect(hash).not.toBe(flowHash(first))
    expect(versions.get("steps", 1, hash)).toMatchObject({ source: "run", flow: edited })

    expect(await child.flows("steps", { runId: "child", version: 1, hash })).toEqual(edited)
    expect(await child.flows("steps", { runId: "child", version: 1 })).toEqual(first)
  })

  it("still records the run stopped when it isn't asked to resume lost runs", async () => {
    const runId = await killedMidB()

    await waitsOn({ resumeLost: false }).resume()

    expect(log.read(runId).find(e => e.kind === "run.finished")).toMatchObject({ status: "stopped", reason: "its fl0 process ended without stopping it" })
    expect(calls).toEqual(["a", "b"])
  })

  it("leaves a lost child Run to its parent, and records it stopped once the parent has finished", async () => {
    const parent = startRun(engineOn(), versions, steps, {})
    const gone = engineOn()
    const child = gone.start(steps, {}, { parent: { runId: parent, nodeId: "sub", index: 0, visit: 0 } })
    void gone.run(child)
    await reached
    const lapsed = () => Date.now() + TTL + 1
    const waits = waitsOn({ now: lapsed, leases: leasesOf("serve:next", lapsed), load: async () => undefined })
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {})

    await waits.resume()

    expect(status(child)).toBe("running")
    expect(calls).toEqual(["a", "b"])
    // The parent's Flow can't be found, so that same pass recorded it stopped.
    expect(status(parent)).toBe("stopped")

    await waits.resume()

    expect(log.read(child).find(e => e.kind === "run.finished")).toMatchObject({ status: "stopped", reason: "its fl0 process ended without stopping it" })
    expect(calls).toEqual(["a", "b"])
    quiet.mockRestore()
  })

  it("leaves a run another live process holds", async () => {
    const runId = await killedMidB()
    leasesOf("watch:live").acquire(runId)

    await waitsOn().resume()

    expect(status(runId)).toBe("running")
    expect(calls).toEqual(["a", "b"])
  })

  it("records the run stopped when its Flow version can't be found", async () => {
    const runId = await killedMidB()
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {})

    await waitsOn({ load: async () => undefined }).resume()

    expect(log.read(runId).find(e => e.kind === "run.finished")).toMatchObject({ status: "stopped", reason: "its fl0 process ended without stopping it" })
    expect(leasesOf("x").holder(runId)).toBeUndefined()
    quiet.mockRestore()
  })

  it("lets go of its runs when it stops, and the next one finishes them", async () => {
    const engine = engineOn()
    const runId = startRun(engine, versions, steps, {})
    const waits = new HumanWaits({ engine, log, load, leases: leasesOf("serve:first"), resumeLost: true, letGo: true })
    void waits.track(runId, engine.run(runId, waits.signal(runId)))
    await reached

    await waits.close("fl0 serve stopped")

    expect(log.read(runId).some(e => e.kind === "run.finished")).toBe(false)
    expect(log.read(runId).at(-1)).toMatchObject({ kind: "node.started", nodeId: "b" })
    expect(status(runId)).toBe("running")
    expect(leasesOf("x").holder(runId)).toBeUndefined()

    // The lease was given back, so the next one waits only for the run to be older than a lease.
    const later = () => Date.now() + TTL + 1
    await waitsOn({ now: later, leases: leasesOf("serve:next", later) }).resume()

    await vi.waitFor(() => expect(status(runId)).toBe("succeeded"))
    expect(starts(runId)).toEqual(["start", "a", "b", "b", "c"])
  })

  it("still stops a run for good when it is stopped by name", async () => {
    const engine = engineOn()
    const runId = startRun(engine, versions, steps, {})
    const waits = waitsOn({ engine, leases: leasesOf("serve:first") })
    void waits.track(runId, engine.run(runId, waits.signal(runId)))
    await reached

    await waits.stop(runId, "stopped by alice")

    expect(log.read(runId).find(e => e.kind === "run.finished")).toMatchObject({ status: "stopped", reason: "stopped by alice" })
  })

  it("is finished by a live fl0 watch that ticks after fl0 serve let it go, not recorded stopped", async () => {
    const engine = engineOn()
    const runId = startRun(engine, versions, steps, {})
    const serve = processWaits("serve", openDb(dbPath), { engine, log, load })
    void serve.track(runId, engine.run(runId, serve.signal(runId)))
    await reached
    await serve.close("fl0 serve stopped")
    expect(status(runId)).toBe("running")

    // To the watcher the run is older than a lease, and nobody holds it.
    const later = () => Date.now() + TTL + 1
    const watch = processWaits("watch", openDb(dbPath), { engine: engineOn(), log, load, now: later })
    closers.push(() => watch.close())
    await watch.tick()

    await vi.waitFor(() => expect(status(runId)).toBe("succeeded"))
    expect(starts(runId)).toEqual(["start", "a", "b", "b", "c"])

    // The next fl0 serve finds it finished, and runs nothing again.
    const next = processWaits("serve", openDb(dbPath), { engine: engineOn(), log, load, now: later })
    closers.push(() => next.close())
    await next.resume()
    expect(calls).toEqual(["a", "b", "b", "c"])
  })

  it("is what fl0 serve and fl0 watch both do for a run whose process died, and fl0 run does not", async () => {
    for (const kind of ["serve", "watch"] as const) {
      calls = []
      died = false
      reached = new Promise(resolve => (midB = resolve))
      const runId = await killedMidB()
      const waits = processWaits(kind, openDb(dbPath), { engine: engineOn(), log, load })
      closers.push(() => waits.close())
      await waits.resume()

      await vi.waitFor(() => expect(status(runId)).toBe("succeeded"))
      expect(calls).toEqual(["a", "b", "b", "c"])
    }

    died = false
    reached = new Promise(resolve => (midB = resolve))
    const runId = await killedMidB()
    const run = processWaits("run", openDb(dbPath), { engine: engineOn(), log, load })
    closers.push(() => run.close())
    await run.resume()

    expect(status(runId)).toBe("running")
  })

  it("names the run and the Flow version when a lost run can't go on", async () => {
    const runId = await killedMidB()
    const error = vi.spyOn(console, "error").mockImplementation(() => {})

    await waitsOn({ load: async () => undefined }).resume()

    expect(error.mock.calls.map(c => String(c[0]))).toEqual([`run ${runId} can't go on: steps v1 can't be found`])
    error.mockRestore()
  })
})
