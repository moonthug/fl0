import { describe, expect, it } from "vitest"
import { FlowVersions, SqliteEventLog, encodeCursor, openDb } from "@fl0/db"
import type { NodeInput, RunEvent } from "@fl0/engine"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"

type Entry = { kind: string; at: string; durationMs?: number; text?: string; tool?: string }
type Attempt = { attempt: number; startedAt: string; endedAt?: string; input?: unknown; log: { cursor?: string; entries: Entry[] }; outcome: Record<string, unknown> & { kind: string } }

// A log whose clock moves one second per event, so each event's time is known.
function setup(events: RunEvent[], start = Date.parse("2026-01-01T00:00:00Z")) {
  let tick = 0
  const db = openDb(":memory:")
  const log = new SqliteEventLog(db, () => new Date(start + 1000 * tick++))
  for (const e of events) log.append(e)
  const app = createApp({ flows: new FlowFolder("/nonexistent", () => []), versions: new FlowVersions(db), skills: () => [], runs: { engine: {} as never, log, db }, secrets: () => [] })
  const get = async (path: string) => app.request(path)
  const attempts = async (nodeId: string, query = "") => (await (await get(`/api/runs/r1/nodes/${nodeId}/attempts${query}`)).json()) as { items: Attempt[] }

  return { get, attempts, at: (n: number) => new Date(start + 1000 * n).toISOString() }
}

const begin: RunEvent = { kind: "run.started", runId: "r1", flowId: "f", flowVersion: 1, trigger: {} }
const input = (n: number): NodeInput => ({ fields: { prompt: { template: "try {{trigger.n}}", value: `try ${n}`, refs: [{ ref: "trigger.n", value: String(n) }] } } })

describe("GET /api/runs/:id/nodes/:nodeId/attempts", () => {
  it("gives a 3-attempt Node 3 entries, each with its own input and outcome", async () => {
    const { attempts, at } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "build", input: input(1) },
      { kind: "node.log", runId: "r1", nodeId: "build", entry: { kind: "text", text: "first try" } },
      { kind: "node.retrying", runId: "r1", nodeId: "build", attempt: 1, cause: "rate-limit", delaySec: 1, reason: "429", costUsd: 0.1 },
      { kind: "node.started", runId: "r1", nodeId: "build", input: input(2) },
      { kind: "node.retrying", runId: "r1", nodeId: "build", attempt: 2, cause: "rate-limit", delaySec: 1, reason: "429 again" },
      { kind: "node.started", runId: "r1", nodeId: "build", input: input(3) },
      { kind: "node.finished", runId: "r1", nodeId: "build", output: { ok: true }, costUsd: 0.25, port: "out" },
    ])

    const { items } = await attempts("build")
    expect(items.map(a => a.attempt)).toEqual([1, 2, 3])
    expect(items.map(a => a.input)).toEqual([input(1), input(2), input(3)])
    expect(items[0]).toMatchObject({ startedAt: at(1), endedAt: at(3), outcome: { kind: "retrying", reason: "429", cause: "rate-limit", costUsd: 0.1 } })
    expect(items[0]!.log.entries).toEqual([{ kind: "text", text: "first try", at: at(2) }])
    expect(items[1]).toMatchObject({ startedAt: at(4), endedAt: at(5), outcome: { kind: "retrying", reason: "429 again" } })
    expect(items[1]!.log.entries).toEqual([])
    expect(items[2]).toMatchObject({ startedAt: at(6), endedAt: at(7), outcome: { kind: "finished", output: { ok: true }, port: "out", costUsd: 0.25 } })
  })

  it("names the Run and attempt a cached attempt reused, in an earlier Run too", async () => {
    const { attempts } = setup([
      { kind: "run.started", runId: "r0", flowId: "f", flowVersion: 1, trigger: {} },
      { kind: "node.started", runId: "r0", nodeId: "gate" },
      { kind: "node.finished", runId: "r0", nodeId: "gate", output: { exitCode: 1 }, costUsd: 0, port: "fail", cacheKey: "k" },
      { kind: "node.started", runId: "r0", nodeId: "gate" },
      { kind: "node.finished", runId: "r0", nodeId: "gate", output: { exitCode: 0 }, costUsd: 0, port: "pass", cacheKey: "k2" },
      begin,
      { kind: "node.started", runId: "r1", nodeId: "gate" },
      { kind: "node.finished", runId: "r1", nodeId: "gate", output: { exitCode: 0 }, costUsd: 0, port: "pass", cacheKey: "k2", cached: { runId: "r0", seq: 5 } },
    ])

    expect((await attempts("gate")).items[0]!.outcome).toMatchObject({ kind: "finished", port: "pass", cached: { runId: "r0", attempt: 2 } })
  })

  it("stamps log entries with their time and a tool result with how long its tool took", async () => {
    const { attempts, at } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool", tool: "Bash", input: "ls" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "text", text: "thinking" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool-result", tool: "Bash", text: "a.ts" } },
    ])

    const entries = (await attempts("a")).items[0]!.log.entries
    expect(entries.map(e => e.at)).toEqual([at(2), at(3), at(4)])
    expect(entries[2]).toEqual({ kind: "tool-result", tool: "Bash", text: "a.ts", at: at(4), durationMs: 2000 })
    expect(entries[0]).not.toHaveProperty("durationMs")
  })

  it("pages an attempt's log oldest first, and turns away a forged cursor", async () => {
    const lines: RunEvent[] = Array.from({ length: 120 }, (_, i) => ({ kind: "node.log", runId: "r1", nodeId: "cmd", entry: { kind: "output", stream: "stdout", text: `line ${i}` } }))
    const { attempts, get } = setup([begin, { kind: "node.started", runId: "r1", nodeId: "cmd" }, ...lines])

    const first = (await attempts("cmd", "?limit=50")).items[0]!.log
    expect(first.entries).toHaveLength(50)
    expect(first.cursor).toBeDefined()
    const next = async (cursor: string) => (await (await get(`/api/runs/r1/nodes/cmd/attempts?limit=50&cursor=${cursor}`)).json()) as { entries: Entry[]; cursor?: string }
    const second = await next(first.cursor!)
    expect(second.entries).toHaveLength(50)
    const third = await next(second.cursor!)
    expect(third.entries).toHaveLength(20)
    expect(third.cursor).toBeUndefined()
    expect([...first.entries, ...second.entries, ...third.entries].map(e => e.text)).toEqual(lines.map((_, i) => `line ${i}`))

    expect((await get("/api/runs/r1/nodes/cmd/attempts?cursor=nonsense")).status).toBe(400)
    expect((await get(`/api/runs/r1/nodes/cmd/attempts?cursor=${encodeCursor({ a: 9, s: 1 })}`)).status).toBe(400)
  })

  it("leaves input out of an older Run's attempts", async () => {
    const { attempts } = setup([begin, { kind: "node.started", runId: "r1", nodeId: "a" }, { kind: "node.finished", runId: "r1", nodeId: "a", output: 1, costUsd: 0 }])

    const [only] = (await attempts("a")).items
    expect(only).not.toHaveProperty("input")
    expect(only!.outcome.kind).toBe("finished")
  })

  it("numbers a looped Node's visits in order", async () => {
    const { attempts } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.finished", runId: "r1", nodeId: "a", output: 1, costUsd: 0 },
      { kind: "node.started", runId: "r1", nodeId: "b" },
      { kind: "node.log", runId: "r1", nodeId: "b", entry: { kind: "text", text: "not a's" } },
      { kind: "node.finished", runId: "r1", nodeId: "b", output: 2, costUsd: 0 },
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.failed", runId: "r1", nodeId: "a", reason: "exit 1", cause: "error" },
    ])

    const { items } = await attempts("a")
    expect(items.map(a => [a.attempt, a.outcome.kind])).toEqual([[1, "finished"], [2, "failed"]])
    expect(items[1]!.outcome).toMatchObject({ reason: "exit 1", cause: "error" })
    expect(items.flatMap(a => a.log.entries)).toEqual([])
  })

  it("tells a waiting Node from a running one, and a Node that never ran", async () => {
    const { attempts } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "ask" },
      { kind: "node.waiting", runId: "r1", nodeId: "ask", until: "2026-01-02T00:00:00Z", question: "ok?" },
      { kind: "node.started", runId: "r1", nodeId: "work" },
    ])

    expect((await attempts("ask")).items[0]).toMatchObject({ outcome: { kind: "waiting" } })
    expect((await attempts("ask")).items[0]).not.toHaveProperty("endedAt")
    expect((await attempts("work")).items[0]).toMatchObject({ outcome: { kind: "running" } })
    expect(await attempts("nobody")).toEqual({ items: [] })
  })

  it("fails an attempt left open when its Run finished", async () => {
    const { attempts, at } = setup([begin, { kind: "node.started", runId: "r1", nodeId: "a" }, { kind: "run.finished", runId: "r1", status: "stopped", reason: "stopped by alex" }])

    expect((await attempts("a")).items[0]).toMatchObject({ endedAt: at(2), outcome: { kind: "failed", reason: "stopped by alex" } })
  })

  it("fails an attempt left open when its Run failed over, not when the handler later finished", async () => {
    const { attempts, at } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "run.failed-over", runId: "r1", status: "stopped", reason: "stopped by alex", cause: "run:stopped" },
      { kind: "edge.taken", runId: "r1", edgeId: "e-fail", traversal: 1 },
      { kind: "node.started", runId: "r1", nodeId: "handler" },
      { kind: "node.finished", runId: "r1", nodeId: "handler", output: 1, costUsd: 0 },
      { kind: "run.finished", runId: "r1", status: "stopped" },
    ])

    expect((await attempts("a")).items).toEqual([expect.objectContaining({ endedAt: at(2), outcome: { kind: "failed", reason: "stopped by alex", cause: "run:stopped" } })])
  })

  it("fails the last attempt of a Node stopped while it waited to retry, keeping the cost its retry counted", async () => {
    const { attempts, at } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.retrying", runId: "r1", nodeId: "a", attempt: 1, cause: "rate-limit", delaySec: 60, reason: "429", costUsd: 0.3 },
      { kind: "node.failed", runId: "r1", nodeId: "a", reason: "429", cause: "rate-limit" },
      { kind: "run.finished", runId: "r1", status: "stopped", reason: "stopped" },
    ])

    const { items } = await attempts("a")
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ endedAt: at(2), outcome: { kind: "failed", reason: "429", cause: "rate-limit", costUsd: 0.3 } })
  })

  it("fails a human Node that timed out with no timeout edge to take, and finishes one that took it", async () => {
    const waited = (nodeId: string): RunEvent[] => [
      { kind: "node.started", runId: "r1", nodeId },
      { kind: "node.waiting", runId: "r1", nodeId, until: "2026-01-02T00:00:00Z" },
      { kind: "node.timed-out", runId: "r1", nodeId, reason: "no answer within 5 min", port: "timeout" },
    ]
    const { attempts, at } = setup([
      begin,
      ...waited("unhandled"),
      { kind: "node.failed", runId: "r1", nodeId: "unhandled", reason: "no answer within 5 min", cause: "timeout" },
      ...waited("handled"),
    ])

    expect((await attempts("unhandled")).items).toEqual([expect.objectContaining({ endedAt: at(3), outcome: { kind: "failed", reason: "no answer within 5 min", cause: "timeout" } })])
    expect((await attempts("handled")).items).toEqual([expect.objectContaining({ endedAt: at(7), outcome: { kind: "finished", port: "timeout", reason: "no answer within 5 min" } })])
  })

  it("closes an attempt cut off when its Node was let go and started again", async () => {
    const { attempts, at } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.finished", runId: "r1", nodeId: "a", output: 1, costUsd: 0 },
      { kind: "run.finished", runId: "r1", status: "succeeded" },
    ])

    const { items } = await attempts("a")
    expect(items.map(a => a.outcome.kind)).toEqual(["failed", "finished"])
    expect(items[0]).toMatchObject({ endedAt: at(2), outcome: { reason: expect.stringContaining("started again") } })
  })

  it("times a tool from its first entry when the provider logs the call again beside its result", async () => {
    const { attempts } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool", tool: "Bash", input: "make" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "text", text: "waiting" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool", tool: "Bash", input: "make" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool-result", tool: "Bash", text: "done" } },
    ])

    expect((await attempts("a")).items[0]!.log.entries.at(-1)).toMatchObject({ kind: "tool-result", durationMs: 3000 })
  })

  it("pairs overlapping calls of the same tool with their own results by id", async () => {
    const { attempts } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool", id: "a", tool: "Bash", input: "make" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool", id: "b", tool: "Bash", input: "make" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool-result", id: "b", tool: "Bash", text: "b done" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "text", text: "waiting" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool-result", id: "a", tool: "Bash", text: "a done" } },
    ])

    const results = (await attempts("a")).items[0]!.log.entries.filter(e => e.kind === "tool-result")
    expect(results.map(e => [e.text, e.durationMs])).toEqual([["b done", 1000], ["a done", 4000]])
  })

  it("times a tool by id from its first entry when the provider repeats the call", async () => {
    const { attempts } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool", id: "x", tool: "Bash", input: "make" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool", id: "x", tool: "Bash", input: "make" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool-result", id: "x", tool: "Bash", text: "done" } },
    ])

    expect((await attempts("a")).items[0]!.log.entries.at(-1)).toMatchObject({ kind: "tool-result", durationMs: 2000 })
  })

  it("pairs an older log's results with the oldest unanswered call of that name", async () => {
    const { attempts } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool", tool: "Read", input: "a.ts" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool", tool: "Read", input: "b.ts" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool-result", tool: "Read", text: "a" } },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "tool-result", text: "b" } },
    ])

    const results = (await attempts("a")).items[0]!.log.entries.filter(e => e.kind === "tool-result")
    expect(results.map(e => e.durationMs)).toEqual([2000, 2000])
  })

  it("turns away a cursor whose place isn't a line of that attempt's log", async () => {
    const { attempts, get } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      ...Array.from({ length: 3 }, (): RunEvent => ({ kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "text", text: "x" } })),
    ])

    expect((await attempts("a", "?limit=1")).items[0]!.log.cursor).toBeDefined()
    expect((await get(`/api/runs/r1/nodes/a/attempts?cursor=${encodeCursor({ a: 1, s: 999 })}`)).status).toBe(400)
    expect((await get(`/api/runs/r1/nodes/a/attempts?cursor=${encodeCursor({ a: 1, s: 1 })}`)).status).toBe(400)
  })

  it("masks secrets in what it answers", async () => {
    const { attempts } = setup([
      begin,
      { kind: "node.started", runId: "r1", nodeId: "a" },
      { kind: "node.log", runId: "r1", nodeId: "a", entry: { kind: "output", stream: "stdout", text: "API_KEY=abc123" } },
      { kind: "node.failed", runId: "r1", nodeId: "a", reason: "API_KEY=abc123 rejected" },
    ])

    expect(JSON.stringify(await attempts("a"))).not.toContain("abc123")
  })

  it("answers 404 for an unknown Run", async () => {
    const { get } = setup([begin])

    expect((await get("/api/runs/nope/nodes/a/attempts")).status).toBe(404)
  })
})
