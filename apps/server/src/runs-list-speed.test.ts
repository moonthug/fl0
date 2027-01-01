import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import type { Engine } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { expect, it } from "vitest"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"

// FL0-189: the canvas polls /api/runs every few seconds, so it must not grow with the events behind it.
it("lists 1,000 Runs over 200k events in under 50ms", { timeout: 120_000 }, async () => {
  const db = openDb(":memory:")
  const log = new SqliteEventLog(db)
  const versions = new FlowVersions(db)
  // Five Flows, recorded as a Run records its graph, so each Run names one by hash (ADR 0018).
  const flows = Array.from({ length: 5 }, (_, i) => versions.see(Flow.parse({
    id: `flow-${i}`, name: `Flow ${i}`, version: 1, policy: { budgetUsd: 5 },
    nodes: [{ type: "trigger", id: "start", label: "Go", source: "manual", x: 0, y: 0 }, { type: "end", id: "done", label: "Done", x: 200, y: 0 }],
    edges: [{ id: "start-done", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }],
  }), { source: "run" }))
  const output = { text: "x".repeat(300) }
  db.transaction(() => {
    for (let r = 0; r < 1000; r++) {
      const runId = `run-${r}`
      log.append({ kind: "run.started", runId, flowId: flows[r % 5]!.flow.id, flowVersion: 1, flowHash: flows[r % 5]!.hash!, trigger: { issue: { key: `PROJ-${r}`, title: "A ticket" } } })
      for (let n = 0; n < 66; n++) {
        log.append({ kind: "node.started", runId, nodeId: `n${n}` })
        log.append({ kind: "node.log", runId, nodeId: `n${n}`, entry: { at: 0, type: "text", text: "working" } as never })
        log.append({ kind: "node.finished", runId, nodeId: `n${n}`, output, costUsd: 0.01 })
      }
      log.append({ kind: "run.finished", runId, status: "succeeded" })
    }
  })
  const app = createApp({
    flows: new FlowFolder(mkdtempSync(join(tmpdir(), "fl0-speed-")), () => []),
    versions,
    skills: () => [],
    runs: { engine: {} as Engine, log, pinning: () => ({ ownRepo: false, unpinned: false }) },
  })
  type Listed = { items: { id: string; costUsd?: number; spentUsd: number }[]; next?: string }
  const list = async (query = "") => (await (await app.request(`/api/runs${query}`)).json()) as Listed
  let all = 0
  for (let page = await list("?limit=200"); ; page = await list(`?limit=200&cursor=${page.next}`)) {
    all += page.items.length
    if (!page.next) break
  }
  expect(all).toBe(1000)

  // Each timed read follows a new event, as while Runs are active; the slow case was the first build after one.
  const times: number[] = []
  for (let i = 0; i < 5; i++) {
    log.append({ kind: "node.finished", runId: `run-${i}`, nodeId: "late", output, costUsd: 1 })
    const start = performance.now()
    expect((await list()).items).toHaveLength(50)
    times.push(performance.now() - start)
    // A prefix: run-1 matches run-1… through run-199, all on one full page.
    const run = (await list(`?run=run-${i}&limit=200`)).items.find(r => r.id === `run-${i}`)!
    expect(run.costUsd).toBeCloseTo(1.66)
    expect(run.spentUsd).toBeCloseTo(1.66)
  }
  const median = times.sort((a, b) => a - b)[2]!
  console.log(`GET /api/runs, 1,000 Runs over ${log.lastSeq()} events: median ${median.toFixed(1)}ms of ${times.map(t => t.toFixed(1)).join(", ")}`)
  expect(log.lastSeq()).toBeGreaterThanOrEqual(200_000)
  expect(median).toBeLessThan(50)
})
