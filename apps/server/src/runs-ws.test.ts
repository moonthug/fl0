import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { serve, type ServerType } from "@hono/node-server"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, SharedFolder, basicExecutors } from "@fl0/engine"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createServer } from "./app.ts"
import { FlowFolder } from "./flows.ts"

// The script waits for the go file, so the test decides when the run may finish.
const waitForGo = "const fs = require('fs'); const t = setInterval(() => fs.existsSync(process.argv[1]) && clearInterval(t), 20)"

type Message = { kind: string; seq: number; status?: string }

describe("/ws/runs/:id", () => {
  let server: ServerType | undefined
  let dir: string
  let log: SqliteEventLog
  let port: number

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "fl0-ws-"))
    const demo = {
      id: "demo",
      name: "Demo",
      version: 1,
      policy: { budgetUsd: 1 },
      nodes: [
        { type: "trigger", id: "start", label: "Go", source: "manual", x: 0, y: 0 },
        { type: "script", id: "wait", label: "Wait", cmd: ["node", "-e", waitForGo, join(dir, "go")], x: 200, y: 0 },
        { type: "end", id: "done", label: "Done", x: 400, y: 0 },
      ],
      edges: [{ id: "start-wait", from: "start", to: "wait" }, { id: "wait-done", from: "wait", to: "done" }],
    }
    writeFileSync(join(dir, "demo.json"), JSON.stringify(demo))
    log = new SqliteEventLog(openDb(join(dir, "db/fl0.db")))
    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const { app, injectWebSocket } = createServer({
      flows: new FlowFolder(dir, () => [], {}),
      versions: new FlowVersions(openDb(":memory:")),
      skills: () => [],
      runs: { engine, log, pinning: () => ({ ownRepo: false, unpinned: false }) },
    })
    port = await new Promise<number>(resolve => {
      server = serve({ fetch: app.fetch, port: 0 }, info => resolve(info.port))
      injectWebSocket(server)
    })
  })

  afterEach(() => new Promise<void>(done => (server ? server.close(() => done()) : done())))

  it("streams a run started over the API to a WebSocket client, live, and lists it afterwards", async () => {
    const res = await fetch(`http://localhost:${port}/api/flows/demo/runs`, { method: "POST" })
    expect(res.status).toBe(202)
    const { runId } = (await res.json()) as { runId: string }

    const seen: Message[] = []
    let beforeGo = -1
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://localhost:${port}/ws/runs/${runId}`)
      ws.onmessage = m => {
        const e = JSON.parse(String(m.data)) as Message
        seen.push(e)
        // Once the script has started, let it finish; everything after this arrives through subscribe.
        if (e.kind === "node.started" && beforeGo < 0) {
          beforeGo = seen.length
          writeFileSync(join(dir, "go"), "")
        }
      }
      ws.onclose = () => resolve()
      ws.onerror = () => reject(new Error("socket error"))
    })

    expect(seen[0]?.kind).toBe("run.started")
    expect(seen.at(-1)).toMatchObject({ kind: "run.finished", status: "succeeded" })
    expect(seen.slice(beforeGo).map(e => e.kind)).toContain("node.finished")
    expect(seen.map(e => e.seq)).toEqual(log.read(runId).map(e => e.seq))

    const { items: runs } = (await (await fetch(`http://localhost:${port}/api/runs`)).json()) as { items: { id: string; status: string }[] }
    expect(runs).toContainEqual(expect.objectContaining({ id: runId, status: "succeeded" }))
  })

  it("follows a retried Run past the run.finished from before its retry, to its new end", async () => {
    const runId = "r-ws-retried"
    for (const e of [
      { kind: "run.started", flowId: "demo", flowVersion: 1, trigger: {} },
      { kind: "node.started", nodeId: "wait" }, { kind: "node.failed", nodeId: "wait", reason: "broke" },
      { kind: "run.finished", status: "failed" },
      { kind: "run.retried", from: "wait", by: "alex" },
    ]) log.append({ ...e, runId } as never)

    const seen: Message[] = []
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://localhost:${port}/ws/runs/${runId}`)
      ws.onmessage = m => {
        seen.push(JSON.parse(String(m.data)) as Message)
        // The replay is in; what follows has to come through the subscription.
        if (seen.length === 5) {
          log.append({ kind: "node.started", runId, nodeId: "wait" })
          log.append({ kind: "run.finished", runId, status: "succeeded" })
        }
      }
      ws.onclose = () => resolve()
      ws.onerror = () => reject(new Error("socket error"))
    })

    expect(seen.map(e => e.kind)).toEqual(["run.started", "node.started", "node.failed", "run.finished", "run.retried", "node.started", "run.finished"])
    expect(seen.at(-1)).toMatchObject({ status: "succeeded" })
  })

  it("closes a socket for a run that does not exist", async () => {
    const code = await new Promise<number>(resolve => {
      const ws = new WebSocket(`ws://localhost:${port}/ws/runs/nope`)
      ws.onclose = e => resolve(e.code)
    })

    expect(code).toBe(4404)
  })
})
