import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import type { Engine } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { expect, it } from "vitest"
import { createApp } from "./app.ts"
import { FlowFolder, formatFlow } from "./flows.ts"

// FL0-194: the stats page reads one row per Run and per node, so 1,000 Runs must answer as fast as the Runs list.
it("gives the stats of 1,000 Runs in under 50ms", { timeout: 120_000 }, async () => {
  const db = openDb(":memory:")
  const log = new SqliteEventLog(db)
  const dir = mkdtempSync(join(tmpdir(), "fl0-stats-speed-"))
  const ids = Array.from({ length: 5 }, (_, i) => `flow-${i}`)
  for (const [i, id] of ids.entries()) {
    writeFileSync(join(dir, `${id}.json`), formatFlow(Flow.parse({
      id, name: `Flow ${i}`, version: 1, policy: { budgetUsd: 5 },
      nodes: [{ type: "trigger", id: "start", label: "Go", source: i ? "manual" : "cron", ...(i ? {} : { cron: "0 9 * * *" }), x: 0, y: 0 }, { type: "end", id: "done", label: "Done", x: 200, y: 0 }],
      edges: [{ id: "start-done", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }],
    })))
  }
  const statuses = ["succeeded", "failed", "stuck", "stopped"] as const
  db.transaction(() => {
    for (let r = 0; r < 1000; r++) {
      const runId = `run-${r}`
      log.append({ kind: "run.started", runId, flowId: ids[r % 5]!, flowVersion: 1, trigger: {} })
      for (let n = 0; n < 10; n++) {
        log.append({ kind: "node.started", runId, nodeId: `n${n}` })
        log.append({ kind: "node.finished", runId, nodeId: `n${n}`, output: {}, costUsd: 0.01 })
      }
      if (r % 7) log.append({ kind: "run.finished", runId, status: statuses[r % 4]!, reason: r % 4 === 3 ? "stopped by someone" : "done" })
    }
  })
  const app = createApp({ flows: new FlowFolder(dir, () => []), versions: new FlowVersions(db), skills: () => [], runs: { engine: {} as Engine, log, pinning: () => ({ ownRepo: false, unpinned: false }) } })
  const stats = async () => (await (await app.request("/api/flows/stats?days=all")).json()) as { runs: number }[]
  expect((await stats()).reduce((n, s) => n + s.runs, 0)).toBe(1000)

  const times: number[] = []
  for (let i = 0; i < 5; i++) {
    const start = performance.now()
    await stats()
    times.push(performance.now() - start)
  }
  const median = times.sort((a, b) => a - b)[2]!
  console.log(`GET /api/flows/stats, 1,000 Runs: median ${median.toFixed(1)}ms of ${times.map(t => t.toFixed(1)).join(", ")}`)
  expect(median).toBeLessThan(50)
})
