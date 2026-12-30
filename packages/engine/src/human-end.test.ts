import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fakeChannel, type FakeChannel } from "@fl0/adapters/testing"
import { Flow, type FlowNode } from "@fl0/graph"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Engine, NotWaitingError } from "./engine.ts"
import { MemoryEventLog } from "./events.ts"
import type { NodeResult } from "./executor.ts"
import { basicExecutors } from "./executors/basic.ts"
import { HumanExecutor, uiChannel } from "./executors/human.ts"
import { RunState } from "./state.ts"
import { SharedFolder } from "./workspaces.ts"

const at = { x: 0, y: 0 }
const trigger = { id: "start", type: "trigger", label: "Start", source: "manual", ...at }
const ask = { id: "ask", type: "human", label: "Ask", channels: [{ type: "chat" }], question: "Which?", timeoutMin: 30, ...at }
const script = (id: string) => ({ id, type: "script", label: id, cmd: ["true"], ...at })
const end = (id: string) => ({ id, type: "end", label: id, outcome: "succeeded", ...at })

const flow = (nodes: unknown[], edges: unknown[]) => Flow.parse({ id: "test", name: "Test", version: 1, policy: { budgetUsd: 5 }, nodes: [trigger, ...nodes], edges })

describe("a human Node and the end of its Run", () => {
  let log: MemoryEventLog
  let chat: FakeChannel
  let calls: string[]

  beforeEach(() => {
    log = new MemoryEventLog()
    chat = fakeChannel("chat")
    calls = []
  })

  function engine() {
    const channels = { ui: uiChannel, chat }
    const script = { run: async (node: FlowNode): Promise<NodeResult> => (calls.push(node.id), { kind: "finished", output: {}, costUsd: 0 }) }

    return new Engine({ log, executors: { ...basicExecutors, script, human: new HumanExecutor(channels) }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-human-end-"))), channels, sleep: async () => {} })
  }

  const of = (runId: string, kind: string, nodeId?: string) => log.read(runId).filter(e => e.kind === kind && (nodeId === undefined || ("nodeId" in e && e.nodeId === nodeId)))

  it("finishes a Run that reaches an End while a human Node on another branch still waits, and closes its asks", async () => {
    const f = flow([ask, script("work"), end("done")], [
      { id: "s-ask", from: "start", to: "ask" },
      { id: "s-work", from: "start", to: "work" },
      { id: "work-done", from: "work", to: "done" },
    ])
    const e = engine()
    const runId = e.start(f, {})

    expect(await e.run(runId)).toMatchObject({ status: "succeeded" })
    expect(of(runId, "run.waiting")).toEqual([])
    expect(of(runId, "node.waiting", "ask")).toHaveLength(1)
    await vi.waitFor(() => expect(chat.closed).toEqual([{ ref: { channel: "chat", n: 1 }, note: "Run ended at done" }]))

    await expect(e.answer(runId, "ask", "late")).rejects.toThrow(NotWaitingError)
    chat.answer({ channel: "chat", n: 1 }, "later", "sam")
    expect(of(runId, "node.answered")).toEqual([])
    expect(of(runId, "node.finished", "ask")).toEqual([])
  })

  // As fl0-ticket-to-pr's board-start → end-started beside install → … → ask: a side branch that closed before the wait began doesn't end the Run.
  it("keeps waiting on a human Node whose wait began after another branch had already reached its End", async () => {
    const f = flow([end("started"), script("work"), ask, end("done")], [
      { id: "s-started", from: "start", to: "started" },
      { id: "s-work", from: "start", to: "work" },
      { id: "work-ask", from: "work", to: "ask" },
      { id: "ask-done", from: "ask", to: "done", port: "answered" },
    ])
    const e = engine()
    const runId = e.start(f, {})

    expect((await e.run(runId)).status).toBe("waiting")
    const seqOf = (kind: string, nodeId: string) => of(runId, kind, nodeId)[0]!.seq
    expect(seqOf("node.finished", "started")).toBeLessThan(seqOf("node.waiting", "ask"))
    expect(chat.closed).toEqual([])

    expect(await e.answer(runId, "ask", "go")).toMatchObject({ status: "succeeded" })
    expect(of(runId, "node.finished", "done")).toHaveLength(1)
  })

  it("makes a human Node visited again wait for a new answer, not one given to its earlier wait", async () => {
    // start → ask → work → ask once more, then work → done.
    const f = flow([ask, script("work"), end("done")], [
      { id: "s-ask", from: "start", to: "ask" },
      { id: "ask-work", from: "ask", to: "work", port: "answered" },
      { id: "work-ask", from: "work", to: "ask", when: "edges.`work-ask`.traversals < 1" },
      { id: "work-done", from: "work", to: "done", when: "edges.`work-ask`.traversals >= 1" },
    ])
    const e = engine()
    const runId = e.start(f, {})
    expect((await e.run(runId)).status).toBe("waiting")

    // The same answer sent twice, as from a double submit: the second was meant for the first wait.
    const first = e.answer(runId, "ask", "c")
    const again = e.answer(runId, "ask", "c")
    expect(await first).toMatchObject({ status: "waiting" })
    await expect(again).rejects.toThrow(NotWaitingError)

    expect(of(runId, "node.answered", "ask")).toHaveLength(1)
    expect(of(runId, "node.waiting", "ask")).toHaveLength(2)
    const state = new RunState(f, runId, log.read(runId))
    expect(state.waiting().map(w => w.nodeId)).toEqual(["ask"])
    expect(state.unsettled()).toEqual([])

    // A new engine on the same log, as after a restart, doesn't apply the first answer either.
    const resumed = engine()
    resumed.adopt(f, runId)
    expect((await resumed.run(runId)).status).toBe("waiting")
    expect(of(runId, "node.answered", "ask")).toHaveLength(1)

    expect(await resumed.answer(runId, "ask", "d")).toMatchObject({ status: "succeeded" })
    expect(of(runId, "node.finished", "ask").map(e => (e as { output: { answer: string } }).output.answer)).toEqual(["c", "d"])
  })

  it("waits once at a human Node after a Run stopped there is retried from a Node before it", async () => {
    // start → onpr → ask → work → done
    const f = flow([script("onpr"), ask, script("work"), end("done")], [
      { id: "s-onpr", from: "start", to: "onpr" },
      { id: "onpr-ask", from: "onpr", to: "ask" },
      { id: "ask-work", from: "ask", to: "work", port: "answered" },
      { id: "work-done", from: "work", to: "done" },
    ])
    const e = engine()
    const runId = e.start(f, {})
    expect((await e.run(runId)).status).toBe("waiting")
    // Picked up again by another engine, as after a restart, before it was stopped.
    const later = engine()
    later.adopt(f, runId)
    expect((await later.run(runId)).status).toBe("waiting")
    expect(await later.stop(runId, "stopped by alex")).toMatchObject({ status: "stopped" })

    const retried = await later.retry(runId, { from: "onpr", by: "alex" })
    if (retried.kind !== "retrying") throw new Error(retried.reason)
    expect(await retried.done).toMatchObject({ status: "waiting" })
    const since = log.read(runId).findLast(e => e.kind === "run.retried")!.seq
    const after = (kind: string) => of(runId, kind, "ask").filter(e => e.seq > since)
    expect(after("node.waiting")).toHaveLength(1)

    expect(await later.answer(runId, "ask", "c")).toMatchObject({ status: "succeeded" })
    expect(after("node.started")).toHaveLength(1)
    expect(calls).toEqual(["onpr", "onpr", "work"])
  })
})

describe("RunState.unsettled", () => {
  const f = flow([ask, script("work")], [
    { id: "s-ask", from: "start", to: "ask" },
    { id: "ask-work", from: "ask", to: "work", port: "answered" },
    { id: "work-ask", from: "work", to: "ask" },
  ])
  const at = (events: Record<string, unknown>[]) => events.map((e, i) => ({ runId: "r", ...e, seq: i + 1, at: "2026-12-30T00:00:00.000Z" })) as never
  const started = { kind: "run.started", flowId: "test", flowVersion: 1, trigger: {} }
  const waits = { kind: "node.waiting", nodeId: "ask", until: "2027-01-02T00:00:00.000Z" }
  const answered = (answer: string) => ({ kind: "node.answered", nodeId: "ask", answer, channel: "ui", by: "canvas" })
  const owedAnswers = (events: Record<string, unknown>[]) => new RunState(f, "r", at(events)).unsettled().flatMap(e => (e.kind === "node.answered" ? [e.answer] : []))

  // The incident's shape, pinning what settle() can replay: answered, finished, visited again, then a second answer whose follow-on was never logged.
  it("owes only the answer to the Node's current visit, not one its earlier visit finished with", () => {
    const events = [
      started,
      { kind: "node.started", nodeId: "ask" }, waits, answered("c"),
      { kind: "node.finished", nodeId: "ask", output: { answer: "c" }, costUsd: 0, port: "answered" },
      { kind: "edge.taken", edgeId: "ask-work", traversal: 1 },
      { kind: "node.started", nodeId: "work" },
      { kind: "node.finished", nodeId: "work", output: {}, costUsd: 0, port: "out" },
      { kind: "edge.taken", edgeId: "work-ask", traversal: 1 },
      { kind: "node.started", nodeId: "ask" }, waits, answered("d"),
    ]

    expect(owedAnswers(events)).toEqual(["d"])
  })

  it("owes nothing for an answer its Node then finished with, or moved past to a new visit", () => {
    const base = [started, { kind: "node.started", nodeId: "ask" }, waits, answered("c")]

    expect(owedAnswers([...base, { kind: "node.finished", nodeId: "ask", output: { answer: "c" }, costUsd: 0, port: "answered" }])).toEqual([])
    expect(owedAnswers([...base, { kind: "node.started", nodeId: "ask" }])).toEqual([])
  })

  // So a restart between an answer and its node.finished still replays it.
  it("still owes an answer nothing followed", () => {
    expect(owedAnswers([started, { kind: "node.started", nodeId: "ask" }, waits, answered("c")])).toEqual(["c"])
  })
})
