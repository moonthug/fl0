import { mkdtempSync, writeFileSync } from "node:fs"
import type { Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { serve, type ServerType } from "@hono/node-server"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, SharedFolder, basicExecutors } from "@fl0/engine"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createServer } from "./app.ts"
import { FlowFolder } from "./flows.ts"

// The script waits for the go file, so the test decides when the run may finish.
const waitForGo = "const fs = require('fs'); const t = setInterval(() => fs.existsSync(process.argv[1]) && clearInterval(t), 20)"

type Message = { kind: string; seq: number; status?: string; nodeId?: string; reason?: string }

const SECRET = "s3cret-token-value"

const sockets: WebSocket[] = []

// A socket on a Run, with what it has received and how it closed.
function watch(port: number, runId: string) {
  const seen: Message[] = []
  const ws = new WebSocket(`ws://localhost:${port}/ws/runs/${runId}`)
  sockets.push(ws)
  ws.onmessage = m => seen.push(JSON.parse(String(m.data)) as Message)
  const closed = new Promise<number>(resolve => (ws.onclose = e => resolve(e.code)))
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error("socket error"))
  })

  return { ws, seen, closed, opened }
}

async function until(check: () => boolean, ms = 2000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out")
    await new Promise(r => setTimeout(r, 10))
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

describe("/ws/runs/:id", () => {
  let server: ServerType | undefined
  let dir: string
  let log: SqliteEventLog
  // A second log on the same database file, standing in for fl0 watch in another process.
  let other: SqliteEventLog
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
      edges: [{ id: "start-wait", from: { node: "start", port: "out" }, to: { node: "wait", port: "in" } }, { id: "wait-done", from: { node: "wait", port: "out" }, to: { node: "done", port: "in" } }],
    }
    writeFileSync(join(dir, "demo.json"), JSON.stringify(demo))
    log = new SqliteEventLog(openDb(join(dir, "db/fl0.db")))
    other = new SqliteEventLog(openDb(join(dir, "db/fl0.db")))
    const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(dir) })
    const { app, injectWebSocket } = createServer({
      flows: new FlowFolder(dir, () => [], {}),
      versions: new FlowVersions(openDb(":memory:")),
      skills: () => [],
      runs: { engine, log, pinning: () => ({ ownRepo: false, unpinned: false }) },
      secrets: () => [SECRET],
      followMs: 50,
    })
    port = await new Promise<number>(resolve => {
      server = serve({ fetch: app.fetch, port: 0 }, info => resolve(info.port))
      injectWebSocket(server)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    sockets.splice(0).forEach(ws => ws.close())
    // A socket left open would keep server.close waiting.
    ;(server as Server | undefined)?.closeAllConnections()
    return new Promise<void>(done => (server ? server.close(() => done()) : done()))
  })

  const start = (runId: string, by = log) => by.append({ kind: "run.started", runId, flowId: "demo", flowVersion: 1, trigger: {} })
  const seqs = (runId: string) => log.read(runId).map(e => e.seq)

  describe("Events another process writes", () => {
    it("arrive in seq order", async () => {
      start("r-two")
      const s = watch(port, "r-two")
      await s.opened
      await until(() => s.seen.length === 1)
      for (const nodeId of ["a", "b", "c"]) other.append({ kind: "node.started", runId: "r-two", nodeId })

      await until(() => s.seen.length === 4)
      expect(s.seen.map(e => e.nodeId)).toEqual([undefined, "a", "b", "c"])
      expect(s.seen.map(e => e.seq)).toEqual(seqs("r-two"))
      s.ws.close()
    })

    it("arrive once each, none missed, when both processes write in turn", async () => {
      start("r-both")
      const s = watch(port, "r-both")
      await s.opened
      await until(() => s.seen.length === 1)
      for (let i = 0; i < 10; i++) (i % 2 ? log : other).append({ kind: "node.started", runId: "r-both", nodeId: `n${i}` })

      await until(() => s.seen.length === 11)
      await sleep(150)
      expect(s.seen.map(e => e.seq)).toEqual(seqs("r-both"))
      s.ws.close()
    })

    it("arrive once each when written while the past is replayed", async () => {
      start("r-replay")
      const read = log.read.bind(log)
      let first = true
      vi.spyOn(log, "read").mockImplementation((runId, afterSeq) => {
        const events = read(runId, afterSeq)
        if (first) {
          first = false
          other.append({ kind: "node.started", runId, nodeId: "theirs" })
          log.append({ kind: "node.started", runId, nodeId: "ours" })
        }
        return events
      })
      const s = watch(port, "r-replay")

      await until(() => s.seen.length === 3)
      await sleep(150)
      expect(s.seen.map(e => e.nodeId)).toEqual([undefined, "theirs", "ours"])
      expect(s.seen.map(e => e.seq)).toEqual(seqs("r-replay"))
      s.ws.close()
    })

    it("close the stream with a run.finished", async () => {
      start("r-done")
      const s = watch(port, "r-done")
      await until(() => s.seen.length === 1)
      other.append({ kind: "run.finished", runId: "r-done", status: "succeeded" })

      expect(await s.closed).toBe(1000)
      expect(s.seen.at(-1)).toMatchObject({ kind: "run.finished", status: "succeeded" })
    })

    it("don't close the stream with a run.finished from before a retry, but do with the next", async () => {
      start("r-again")
      other.append({ kind: "run.finished", runId: "r-again", status: "failed" })
      other.append({ kind: "run.retried", runId: "r-again", from: "wait", by: "alex" } as never)
      const s = watch(port, "r-again")
      await until(() => s.seen.length === 3)
      await sleep(150)
      expect(s.ws.readyState).toBe(WebSocket.OPEN)

      other.append({ kind: "run.finished", runId: "r-again", status: "failed" })
      expect(await s.closed).toBe(1000)
      expect(s.seen.map(e => e.kind)).toEqual(["run.started", "run.finished", "run.retried", "run.finished"])
    })

    it("close the stream with a run.finished after a retry both written live", async () => {
      start("r-live-retry")
      const s = watch(port, "r-live-retry")
      await until(() => s.seen.length === 1)
      other.append({ kind: "run.retried", runId: "r-live-retry", from: "wait", by: "alex" } as never)
      other.append({ kind: "node.started", runId: "r-live-retry", nodeId: "wait" })
      other.append({ kind: "run.finished", runId: "r-live-retry", status: "succeeded" })

      expect(await s.closed).toBe(1000)
      expect(s.seen.map(e => e.kind)).toEqual(["run.started", "run.retried", "node.started", "run.finished"])
    })

    it("arrive with secrets masked", async () => {
      start("r-secret")
      const s = watch(port, "r-secret")
      await until(() => s.seen.length === 1)
      other.append({ kind: "node.failed", runId: "r-secret", nodeId: "wait", reason: `bad token ${SECRET}` })

      await until(() => s.seen.length === 2)
      expect(JSON.stringify(s.seen)).not.toContain(SECRET)
      expect(s.seen[1]!.reason).toContain("bad token")
      s.ws.close()
    })
  })

  it("reads only Events after the last one sent, and stops reading once the socket closes", async () => {
    start("r-new")
    const read = vi.spyOn(log, "read")
    const s = watch(port, "r-new")
    await until(() => s.seen.length === 1)
    other.append({ kind: "node.started", runId: "r-new", nodeId: "a" })
    await until(() => s.seen.length === 2)
    await sleep(150)

    const calls = read.mock.calls.filter(([runId]) => runId === "r-new")
    expect(calls[0]).toEqual(["r-new"])
    const after = calls.slice(1).map(([, afterSeq]) => afterSeq)
    expect(after.every(seq => seq === s.seen[0]!.seq || seq === s.seen[1]!.seq)).toBe(true)
    expect(after.at(-1)).toBe(s.seen[1]!.seq)

    s.ws.close()
    await s.closed
    await sleep(100)
    const count = read.mock.calls.length
    await sleep(200)
    expect(read.mock.calls.length).toBe(count)
  })

  it("ends only the socket whose read failed", async () => {
    start("r-bad")
    start("r-good")
    const read = log.read.bind(log)
    let badReads = 0
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(log, "read").mockImplementation((runId, afterSeq) => {
      if (runId === "r-bad" && ++badReads >= 2) throw new Error("disk gone")
      return read(runId, afterSeq)
    })
    const good = watch(port, "r-good")
    await until(() => good.seen.length === 1)
    const bad = watch(port, "r-bad")

    expect(await bad.closed).toBe(1011)
    expect(error).toHaveBeenCalledWith(expect.stringContaining("/ws/runs/r-bad"))
    other.append({ kind: "node.started", runId: "r-good", nodeId: "a" })
    await until(() => good.seen.length === 2)
    good.ws.close()
  })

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
