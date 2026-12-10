import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, SharedFolder, basicExecutors } from "@fl0/engine"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"
import { HumanWaits, flowLoader } from "./waiting.ts"

const ask = {
  id: "ask-flow",
  name: "Ask",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "start", label: "Go", source: "manual", x: 0, y: 0 },
    { type: "human", id: "ask", label: "Ask", channel: "ui", question: "Ship it?", timeoutMin: 30, x: 200, y: 0 },
    { type: "script", id: "next", label: "Next", cmd: ["node", "-e", "0"], x: 400, y: 0 },
    { type: "script", id: "late", label: "Late", cmd: ["node", "-e", "0"], x: 400, y: 100 },
  ],
  edges: [
    { id: "start-ask", from: "start", to: "ask" },
    { id: "ask-next", from: "ask", to: "next" },
    { id: "ask-late", from: "ask", to: "late", on: "timeout" },
  ],
}

// The same, with a branch that finishes after ask starts waiting, so the run's last node event isn't node.waiting.
const askSide = {
  ...ask,
  id: "ask-side",
  nodes: [...ask.nodes, { type: "script", id: "side", label: "Side", cmd: ["node", "-e", "0"], x: 200, y: 200 }],
  edges: [...ask.edges, { id: "start-side", from: "start", to: "side" }],
}

describe("human nodes on the server", () => {
  let dir: string
  let dbPath: string
  const waits: HumanWaits[] = []

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fl0-human-"))
    dbPath = join(dir, "db/fl0.db")
    writeFileSync(join(dir, "ask-flow.json"), JSON.stringify(ask))
    writeFileSync(join(dir, "ask-side.json"), JSON.stringify(askSide))
  })
  afterEach(() => Promise.all(waits.splice(0).map(w => w.close())))

  // One server process: its own engine and log on the shared db, as after each restart.
  const boot = (now = () => Date.now()) => {
    const log = new SqliteEventLog(openDb(dbPath))
    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const flows = new FlowFolder(dir, () => [], {})
    const versions = new FlowVersions(openDb(":memory:"))
    const human = new HumanWaits({ engine, log, load: flowLoader(versions, flows), now })
    waits.push(human)
    const app = createApp({ flows, versions, skills: () => [], runs: { engine, log, waits: human, pinning: () => ({ ownRepo: false, unpinned: false }) } })

    return { app, log, human }
  }

  const post = (app: ReturnType<typeof createApp>, path: string, body: unknown) =>
    app.request(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })

  const startWaiting = async (app: ReturnType<typeof createApp>, log: SqliteEventLog, flowId = ask.id) => {
    const { runId } = (await (await post(app, `/api/flows/${flowId}/runs`, {})).json()) as { runId: string }
    await vi.waitFor(() => expect(log.runs().find(r => r.id === runId)?.status).toBe("waiting"))

    return runId
  }

  const nodesRun = (log: SqliteEventLog, runId: string) => log.read(runId).flatMap(e => (e.kind === "node.started" ? [e.nodeId] : []))

  it("resumes a run answered over HTTP", async () => {
    const { app, log } = boot()
    const runId = await startWaiting(app, log)
    expect(log.read(runId).find(e => e.kind === "node.waiting")).toMatchObject({ nodeId: "ask", question: "Ship it?" })

    const res = await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: "yes" })

    expect(res.status).toBe(202)
    await vi.waitFor(() => expect(log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
    expect(nodesRun(log, runId)).toEqual(["start", "ask", "next"])
    expect(log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: "yes" } })
  })

  it("answers 409 when the node isn't waiting, 404 for an unknown run and 400 for a bad body", async () => {
    const { app, log } = boot()
    const runId = await startWaiting(app, log)

    expect((await post(app, `/api/runs/${runId}/answer`, { nodeId: "next", answer: "yes" })).status).toBe(409)
    expect((await post(app, "/api/runs/nope/answer", { nodeId: "ask", answer: "yes" })).status).toBe(404)
    expect((await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask" })).status).toBe(400)
  })

  it("takes the timeout edge when the time runs out", async () => {
    const { app, log } = boot(() => Date.now() + 31 * 60_000)
    const { runId } = (await (await post(app, "/api/flows/ask-flow/runs", {})).json()) as { runId: string }

    await vi.waitFor(() => expect(log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
    expect(nodesRun(log, runId)).toEqual(["start", "ask", "late"])
    expect(log.read(runId).some(e => e.kind === "node.timed-out")).toBe(true)
  })

  it("takes the timeout edge after a restart", async () => {
    const first = boot()
    const runId = await startWaiting(first.app, first.log)
    await first.human.close()

    // A new process with a clock past the deadline finds the waiting run in the log.
    const second = boot(() => Date.now() + 31 * 60_000)
    await second.human.resume()

    await vi.waitFor(() => expect(second.log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
    expect(nodesRun(second.log, runId)).toEqual(["start", "ask", "late"])
  })

  it("leaves alone a running run that another process drives", async () => {
    const { log, human } = boot(() => Date.now() + 31 * 60_000)
    // As `fl0 run` leaves it: ask waits on one branch while the other process has started a node on another.
    const runId = "cli-run"
    log.append({ kind: "run.started", runId, flowId: "ask-flow", flowVersion: 1, trigger: {} })
    log.append({ kind: "node.started", runId, nodeId: "ask" })
    log.append({ kind: "node.waiting", runId, nodeId: "ask", until: new Date().toISOString() })
    log.append({ kind: "node.started", runId, nodeId: "next" })
    expect(log.runs().find(r => r.id === runId)?.status).toBe("running")

    await human.resume()
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(log.read(runId).map(e => e.kind)).not.toContain("node.timed-out")
  })

  it("takes the timeout edge after a restart when another branch finished after the wait began", async () => {
    const first = boot()
    const runId = await startWaiting(first.app, first.log, askSide.id)
    expect(nodesRun(first.log, runId)).toEqual(["start", "ask", "side"])
    await first.human.close()

    const second = boot(() => Date.now() + 31 * 60_000)
    await second.human.resume()

    await vi.waitFor(() => expect(second.log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
    expect(nodesRun(second.log, runId)).toEqual(["start", "ask", "side", "late"])
  })

  it("refuses with 409 an answer to a run another process is still driving", async () => {
    const { app, log } = boot()
    const runId = "cli-run"
    log.append({ kind: "run.started", runId, flowId: ask.id, flowVersion: 1, trigger: {} })
    log.append({ kind: "node.started", runId, nodeId: "ask" })
    log.append({ kind: "node.waiting", runId, nodeId: "ask", until: new Date(Date.now() + 60_000).toISOString() })
    log.append({ kind: "node.started", runId, nodeId: "next" })

    expect((await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: "yes" })).status).toBe(409)
    expect(log.read(runId).map(e => e.kind)).not.toContain("node.answered")
  })

  it("answers a run after a restart", async () => {
    const first = boot()
    const runId = await startWaiting(first.app, first.log)
    await first.human.close()

    const second = boot()
    await second.human.resume()

    expect((await post(second.app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: "yes" })).status).toBe(202)
    await vi.waitFor(() => expect(second.log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
    expect(nodesRun(second.log, runId)).toEqual(["start", "ask", "next"])
  })
})
