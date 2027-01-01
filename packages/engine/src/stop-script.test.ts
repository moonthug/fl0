import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "./engine.ts"
import { MemoryEventLog } from "./events.ts"
import { basicExecutors } from "./executors/basic.ts"
import { SubflowExecutor } from "./executors/subflow.ts"
import { alive, pidsIn, TREE } from "./executors/tree-fixture.ts"
import { SharedFolder } from "./workspaces.ts"

const at = { x: 0, y: 0 }
const start = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }

const flow = (id: string, nodes: unknown[], edges: unknown[]) => Flow.parse({ id, name: id, version: 1, policy: { budgetUsd: 5 }, nodes: [start, ...nodes], edges })

// Runs as long as the gates of FL0-264's child did, through children that would hold the pipes open.
const gates = flow("gates", [{ id: "gates", type: "script", label: "Gates", cmd: TREE, timeoutSec: 600, ...at }], [{ id: "s-g", from: { node: "start", port: "out" }, to: { node: "gates", port: "in" } }])
const parent = flow(
  "parent",
  [{ id: "sub", type: "subflow", label: "Sub", flow: "gates", ...at }, { id: "done", type: "end", label: "Done", ...at }],
  [{ id: "s-sub", from: { node: "start", port: "out" }, to: { node: "sub", port: "in" } }, { id: "sub-done", from: { node: "sub", port: "out" }, to: { node: "done", port: "in" } }],
)

describe("stopping a Run in a script Node", () => {
  let dir: string
  let log: MemoryEventLog
  let engine: Engine

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-stop-script-"))
    log = new MemoryEventLog()
    const subflow = new SubflowExecutor({ flows: id => ({ gates, parent })[id], engine: () => engine, log })
    engine = new Engine({ log, executors: { ...basicExecutors, subflow }, workspaces: new SharedFolder(dir) })
  })

  it("ends the Run stopped within seconds, and kills the command's whole process tree", async () => {
    const runId = engine.start(gates, {})
    const controller = new AbortController()
    const outcome = engine.run(runId, controller.signal)
    const pids = await pidsIn(dir)
    const stopped = Date.now()
    controller.abort("stopped by me")

    expect(await outcome).toEqual({ status: "stopped", reason: "stopped by me" })
    expect(Date.now() - stopped).toBeLessThan(3000)
    expect(log.read(runId).find(e => e.kind === "node.failed")).toMatchObject({ nodeId: "gates", reason: "stopped by me" })
    await expect.poll(() => pids.filter(alive)).toEqual([])
  })

  it("stops a parent and its child Run at once while the child is in a script Node", async () => {
    const runId = engine.start(parent, {})
    const controller = new AbortController()
    const outcome = engine.run(runId, controller.signal)
    const pids = await pidsIn(dir)
    const stopped = Date.now()
    controller.abort("stopped by me")

    expect((await outcome).status).toBe("stopped")
    expect(Date.now() - stopped).toBeLessThan(3000)
    const child = log.children(runId)[0]!
    expect(log.read(child.runId).at(-1)).toMatchObject({ kind: "run.finished", status: "stopped" })
    await expect.poll(() => pids.filter(alive)).toEqual([])
  })

  // The process driving the parent drives its child too, so a stop asked of the child reaches the loop running it.
  it("hands the child Run to drive, whose signal stops the child alone, and says when the child has ended", async () => {
    const driven: string[] = []
    const ended: string[] = []
    const child = new AbortController()
    const subflow = new SubflowExecutor({
      flows: id => ({ gates, parent })[id],
      engine: () => engine,
      log,
      drive: runId => {
        driven.push(runId)
        return { signal: child.signal, done: () => ended.push(runId) }
      },
    })
    engine = new Engine({ log, executors: { ...basicExecutors, subflow }, workspaces: new SharedFolder(dir) })
    const runId = engine.start(parent, {})
    const outcome = engine.run(runId)
    const pids = await pidsIn(dir)
    const childId = log.children(runId)[0]!.runId
    expect(driven).toEqual([childId])
    expect(ended).toEqual([])
    child.abort("stopped by me")

    expect((await outcome).status).toBe("failed")
    expect(log.read(childId).at(-1)).toMatchObject({ kind: "run.finished", status: "stopped", reason: "stopped by me" })
    expect(ended).toEqual([childId])
    await expect.poll(() => pids.filter(alive)).toEqual([])
  })

  // Another process holding the child's lease is driving it, so running it here too would do its work twice.
  it("fails the subflow Node without running a child Run that drive refuses", async () => {
    const subflow = new SubflowExecutor({
      flows: id => ({ gates, parent })[id],
      engine: () => engine,
      log,
      drive: runId => {
        throw new Error(`run ${runId} is held by watch:other`)
      },
    })
    engine = new Engine({ log, executors: { ...basicExecutors, subflow }, workspaces: new SharedFolder(dir) })
    const runId = engine.start(parent, {})

    expect((await engine.run(runId)).status).toBe("failed")
    const childId = log.children(runId)[0]!.runId
    expect(log.read(runId).find(e => e.kind === "node.failed")).toMatchObject({ nodeId: "sub", reason: expect.stringContaining("held by watch:other") })
    expect(log.read(childId).some(e => e.kind === "node.started")).toBe(false)
  })
})
