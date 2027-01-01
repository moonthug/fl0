import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FlowVersions, SqliteEventLog, openDb, schema } from "@fl0/db"
import { FLOW_FORMAT, type Flow } from "@fl0/graph"
import { fakeChannel } from "@fl0/adapters/testing"
import type { Adapter, ChannelDef } from "@fl0/adapters"
import { Engine, HumanExecutor, SharedFolder, basicExecutors, channelRegistry } from "@fl0/engine"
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
    { type: "end", id: "answered", label: "Answered", x: 600, y: 0 },
    { type: "end", id: "timed-out", label: "Timed out", x: 600, y: 100 },
  ],
  edges: [
    { id: "start-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } },
    { id: "ask-next", from: { node: "ask", port: "answered" }, to: { node: "next", port: "in" } },
    { id: "ask-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } },
    { id: "next-answered", from: { node: "next", port: "out" }, to: { node: "answered", port: "in" } },
    { id: "late-timed-out", from: { node: "late", port: "out" }, to: { node: "timed-out", port: "in" } },
  ],
}

// The same ask, with buttons and with a form.
const askChoice = { ...ask, id: "ask-choice", nodes: ask.nodes.map(n => (n.id === "ask" ? { ...n, options: { kind: "choice", choices: ["ship", "hold"] } } : n)) }
const askForm = {
  ...ask,
  id: "ask-form",
  nodes: ask.nodes.map(n => (n.id === "ask" ? { ...n, options: { kind: "form", fields: [{ name: "env", label: "Env", choices: ["dev", "prod"] }, { name: "note", label: "Note" }] } } : n)),
}

// The same, with a branch that finishes after ask starts waiting, so the run's last node event isn't node.waiting.
const askSide = {
  ...ask,
  id: "ask-side",
  nodes: [...ask.nodes, { type: "script", id: "side", label: "Side", cmd: ["node", "-e", "0"], x: 200, y: 200 }, { type: "end", id: "side-done", label: "Side done", x: 400, y: 200 }],
  edges: [...ask.edges, { id: "start-side", from: { node: "start", port: "out" }, to: { node: "side", port: "in" } }, { id: "side-side-done", from: { node: "side", port: "out" }, to: { node: "side-done", port: "in" } }],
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
    writeFileSync(join(dir, "ask-choice.json"), JSON.stringify(askChoice))
    writeFileSync(join(dir, "ask-form.json"), JSON.stringify(askForm))
  })
  afterEach(() => Promise.all(waits.splice(0).map(w => w.close())))

  // One server process: its own engine and log on the shared db, as after each restart.
  const boot = (now = () => Date.now(), adapters: Record<string, Adapter> = {}, versions = new FlowVersions(openDb(":memory:"))) => {
    const channels = channelRegistry(adapters)
    const log = new SqliteEventLog(openDb(dbPath))
    const engine = new Engine({ log, executors: { ...basicExecutors, human: new HumanExecutor(channels) }, workspaces: new SharedFolder(dir), channels })
    const flows = new FlowFolder(dir, () => [], adapters)
    const human = new HumanWaits({ engine, log, load: flowLoader(versions, flows), now })
    waits.push(human)
    const app = createApp({ flows, versions, skills: () => [], channels, runs: { engine, log, waits: human, pinning: () => ({ ownRepo: false, unpinned: false }) } })

    return { app, log, human }
  }

  const withChannel = (channel: ChannelDef): Record<string, Adapter> => ({ chat: { id: "chat", connect: async () => {}, ops: {}, triggers: {}, channels: { chat: channel } } })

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
    expect(nodesRun(log, runId)).toEqual(["start", "ask", "next", "answered"])
    expect(log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: "yes", channel: "ui", by: "canvas" } })
  })

  // A stale page, or a POST sent again, names a wait the Node has moved past: it mustn't be taken by the wait the Node has now.
  it("refuses a canvas answer for an earlier wait than the one the Node is waiting on, and takes one for the current wait", async () => {
    const { app, log } = boot()
    const runId = await startWaiting(app, log)
    const wait = log.read(runId).find(e => e.kind === "node.waiting")!.seq

    const stale = await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: "yes", wait: wait - 1 })
    expect(stale.status).toBe(409)
    expect(log.read(runId).map(e => e.kind)).not.toContain("node.answered")

    expect((await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: "yes", wait })).status).toBe(202)
    await vi.waitFor(() => expect(log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
  })

  it("outputs the choice picked on the canvas, and refuses one that isn't a choice", async () => {
    const { app, log } = boot()
    const runId = await startWaiting(app, log, askChoice.id)
    expect(log.read(runId).find(e => e.kind === "node.waiting")).toMatchObject({ options: { kind: "choice", choices: ["ship", "hold"] } })

    const refused = await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: "maybe" })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'the answer must be one of: ship, hold' })
    expect((await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: "hold" })).status).toBe(202)
    await vi.waitFor(() => expect(log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
    expect(log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: "hold", channel: "ui" } })
  })

  it("takes a form's answer as an object, and refuses one missing a field", async () => {
    const { app, log } = boot()
    const runId = await startWaiting(app, log, askForm.id)

    expect((await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: { env: "prod" } })).status).toBe(400)
    expect((await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: { env: "prod", note: 3 } })).status).toBe(400)
    expect((await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: { env: "prod", note: "x" } })).status).toBe(202)
    await vi.waitFor(() => expect(log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: { env: "prod", note: "x" } } }))
  })

  it("records who answered on the canvas, when the body says", async () => {
    const { app, log } = boot()
    const runId = await startWaiting(app, log)

    await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: "yes", by: "alex" })
    await vi.waitFor(() => expect(log.read(runId).find(e => e.kind === "node.answered")).toMatchObject({ channel: "ui", by: "alex" }))
  })

  it("lists the channel types it knows, with their config schemas", async () => {
    const { app } = boot(undefined, withChannel(fakeChannel("chat")))
    const channels = (await (await app.request("/api/channels")).json()) as Record<string, unknown>

    expect(Object.keys(channels)).toEqual(["ui", "chat"])
    expect(channels.ui).toMatchObject({ type: "object" })
  })

  it("resumes a run answered on another channel, after a restart too, and closes the canvas's question", async () => {
    const chat = fakeChannel("chat")
    const adapters = withChannel(chat)
    writeFileSync(join(dir, "ask-flow.json"), JSON.stringify({ ...ask, nodes: ask.nodes.map(n => (n.id === "ask" ? { ...n, channel: undefined, channels: [{ type: "ui" }, { type: "chat" }] } : n)) }))
    const first = boot(undefined, adapters)
    const runId = await startWaiting(first.app, first.log)
    first.human.close()
    chat.answer({ channel: "chat", n: 1 }, "too early", "nobody")
    expect(first.log.read(runId).some(e => e.kind === "node.answered")).toBe(false)

    const second = boot(undefined, adapters)
    await second.human.resume()
    chat.answer({ channel: "chat", n: 1 }, "yes", "sam")

    await vi.waitFor(() => expect(second.log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
    expect(second.log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: "yes", channel: "chat", by: "sam" } })
    expect((await post(second.app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: "no" })).status).toBe(409)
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
    expect(nodesRun(log, runId)).toEqual(["start", "ask", "late", "timed-out"])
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
    expect(nodesRun(second.log, runId)).toEqual(["start", "ask", "late", "timed-out"])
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
    // The run reads as waiting from ask's node.waiting on, so the side branch may still be on its way to its End.
    await vi.waitFor(() => expect(nodesRun(first.log, runId)).toEqual(["start", "ask", "side", "side-done"]))
    await vi.waitFor(() => expect(first.log.read(runId).at(-1)?.kind).toBe("run.waiting"))
    await first.human.close()

    const second = boot(() => Date.now() + 31 * 60_000)
    await second.human.resume()

    await vi.waitFor(() => expect(second.log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
    expect(nodesRun(second.log, runId)).toEqual(["start", "ask", "side", "side-done", "late", "timed-out"])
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
    expect(nodesRun(second.log, runId)).toEqual(["start", "ask", "next", "answered"])
  })

  it("asks again after a restart on a stored version saved with the old one-channel shape", async () => {
    // Version 1 is recorded as it was saved before channels; the file has moved on, so the loader uses the stored one.
    const versions = new FlowVersions(openDb(join(dir, "versions.db")))
    const old = { ...ask, edges: [...ask.edges.filter(e => e.id !== "ask-late"), { id: "ask-again", from: { node: "ask", port: "timeout" }, to: { node: "ask", port: "in" }, maxTraversals: 1 }] }
    versions.see(old as unknown as Flow, { source: "canvas" })
    writeFileSync(join(dir, "ask-flow.json"), JSON.stringify({ ...ask, version: 2 }))
    const { log, human } = boot(() => Date.now() + 31 * 60_000, {}, versions)
    const runId = "old-run"
    log.append({ kind: "run.started", runId, flowId: ask.id, flowVersion: 1, trigger: {} })
    log.append({ kind: "workspace.opened", runId, workspace: { type: "shared", path: dir } })
    log.append({ kind: "node.started", runId, nodeId: "ask" })
    log.append({ kind: "node.waiting", runId, nodeId: "ask", until: new Date().toISOString() })
    log.append({ kind: "run.waiting", runId, nodeIds: ["ask"] })

    await human.resume()

    // It timed out, looped back to ask, and asked again rather than crashing on the old shape.
    await vi.waitFor(() => expect(log.read(runId).filter(e => e.kind === "node.waiting")).toHaveLength(2))
    expect(log.read(runId).filter(e => e.kind === "node.waiting").at(-1)).toMatchObject({ asks: [{ channel: "ui" }] })
    expect(log.read(runId).some(e => e.kind === "node.failed")).toBe(false)
  })

  // A run left waiting on `stored`, the graph the flows table holds for version 1; the file has moved on to version 2.
  const waitingOnStored = (stored: unknown) => {
    const db = openDb(join(dir, "versions.db"))
    const versions = new FlowVersions(db)
    versions.see(stored as Flow, { source: "canvas" })
    writeFileSync(join(dir, "ask-flow.json"), JSON.stringify({ ...ask, version: 2 }))
    const booted = boot(undefined, {}, versions)
    const runId = "old-run"
    booted.log.append({ kind: "run.started", runId, flowId: ask.id, flowVersion: 1, trigger: {} })
    booted.log.append({ kind: "workspace.opened", runId, workspace: { type: "shared", path: dir } })
    booted.log.append({ kind: "node.started", runId, nodeId: "start" })
    booted.log.append({ kind: "node.finished", runId, nodeId: "start", output: {}, costUsd: 0 })
    booted.log.append({ kind: "edge.taken", runId, edgeId: "start-ask", traversal: 1 })
    booted.log.append({ kind: "node.started", runId, nodeId: "ask" })
    booted.log.append({ kind: "node.waiting", runId, nodeId: "ask", until: new Date(Date.now() + 60_000).toISOString() })
    booted.log.append({ kind: "run.waiting", runId, nodeIds: ["ask"] })

    return { ...booted, db, versions, runId }
  }

  it("resumes a waiting run whose stored Flow version is in format 1, down the answered port to its End", async () => {
    // `ask` is format 1 as written: no format, a human node's one `channel`, and edges that say `on` rather than a port.
    const { app, log, human, db, versions, runId } = waitingOnStored(ask)
    expect(versions.get(ask.id, 1)?.flow).toMatchObject({ format: FLOW_FORMAT, edges: expect.arrayContaining([{ id: "ask-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } }]) })

    await human.resume()
    expect((await post(app, `/api/runs/${runId}/answer`, { nodeId: "ask", answer: "yes" })).status).toBe(202)

    await vi.waitFor(() => expect(log.runs().find(r => r.id === runId)?.status).toBe("succeeded"))
    expect(nodesRun(log, runId)).toEqual(["start", "ask", "next", "answered"])
    // Reading migrated it; the row is as it was saved.
    expect(db.select().from(schema.flows).all().map(r => r.graph)).toEqual([ask])
  })

  it("leaves a waiting run whose stored Flow version is in a newer format, saying to update fl0", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const { log, human, runId } = waitingOnStored({ ...ask, format: FLOW_FORMAT + 1 })

    await human.resume()

    expect(errors.mock.calls.flat().join("\n")).toMatch(new RegExp(`run ${runId} can't go on: .*format ${FLOW_FORMAT + 1}.*update fl0`))
    expect(log.runs().find(r => r.id === runId)?.status).toBe("waiting")
    errors.mockRestore()
  })
})
