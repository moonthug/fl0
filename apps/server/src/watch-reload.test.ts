import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { defineAdapter } from "@fl0/adapters"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, SharedFolder, basicExecutors } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { FlowFolder } from "./flows.ts"
import { startRun } from "./start-run.ts"
import { Watcher } from "./watch.ts"

// A Flow whose one script prints what it says; `ms` keeps it running that long first.
const example = (says: string, version = 0, ms = 0) => ({
  id: "example-flow", name: "Example", version, policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "start", label: "Ready", source: "adapter", adapter: "stub", event: "issue.ready", config: {}, x: 0, y: 0 },
    { type: "script", id: "work", label: "Work", cmd: ["node", "-e", `setTimeout(() => console.log(${JSON.stringify(says)}), ${ms})`], x: 200, y: 0 },
    { type: "end", id: "done", label: "Done", x: 400, y: 0 },
  ],
  edges: [{ id: "start-work", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }, { id: "work-done", from: { node: "work", port: "out" }, to: { node: "done", port: "in" } }],
})

describe("fl0 watch on an engine, with the Flow saved while it watches", () => {
  async function watching() {
    const dir = mkdtempSync(join(tmpdir(), "fl0-watch-reload-"))
    const folder = new FlowFolder(join(dir, "flows"))
    mkdirSync(join(dir, "flows"))
    const log = new SqliteEventLog(openDb(join(dir, "fl0.db")))
    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const versions = new FlowVersions(openDb(join(dir, "fl0.db")))
    let fire!: (payload: unknown) => Promise<unknown> | undefined
    const stub = defineAdapter({
      id: "stub", ops: {}, connect: async () => {},
      triggers: { "issue.ready": { config: z.object({}), payload: z.unknown(), watch: (_c: unknown, f: typeof fire) => ((fire = f), () => {}) } },
    })
    const runIds: string[] = []
    const watcher = new Watcher({
      source: folder, adapters: { stub }, print: () => {},
      start: (flow, trigger, signal) => {
        const runId = startRun(engine, versions, flow, trigger)
        runIds.push(runId)

        return { runId, done: engine.run(runId, signal) }
      },
    })
    // What a run recorded: the version it started on, and everything it printed.
    const ran = (i: number) => {
      const events = log.read(runIds[i]!)
      const started = events.find(e => e.kind === "run.started") as { flowVersion: number }

      return { version: started.flowVersion, said: JSON.stringify(events) }
    }

    return { folder, watcher, fire: (key: string) => fire({ issue: { key } }), ran }
  }

  it("starts the next run on the version saved, running its changed node", async () => {
    const w = await watching()
    expect((await w.folder.save("example-flow", Flow.parse(example("from the first")))).ok).toBe(true)
    await w.watcher.start()

    expect((await w.folder.save("example-flow", Flow.parse(example("from the second", 1)))).ok).toBe(true)
    await w.watcher.reload()
    await w.fire("TST-1")

    expect(w.ran(0).version).toBe(2)
    expect(w.ran(0).said).toContain("from the second")
    await w.watcher.stop()
  })

  it("finishes a run that started before the save on the version it started on", async () => {
    const w = await watching()
    await w.folder.save("example-flow", Flow.parse(example("from the first", 0, 300)))
    await w.watcher.start()

    const first = w.fire("TST-1")
    await w.folder.save("example-flow", Flow.parse(example("from the second", 1)))
    await w.watcher.reload()
    await first
    await w.fire("TST-2")

    expect(w.ran(0)).toMatchObject({ version: 1 })
    expect(w.ran(0).said).toContain("from the first")
    expect(w.ran(0).said).not.toContain("from the second")
    expect(w.ran(1).version).toBe(2)
    expect(w.ran(1).said).toContain("from the second")
    await w.watcher.stop()
  })
})
