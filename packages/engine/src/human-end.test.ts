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

  // `slow` Nodes finish only once `release` is called, so a test can order branches.
  let release: () => void = () => {}
  function engine() {
    const channels = { ui: uiChannel, chat }
    const gate = new Promise<void>(r => (release = r))
    const script = {
      run: async (node: FlowNode): Promise<NodeResult> => {
        calls.push(node.id)
        if (node.id.startsWith("slow")) await gate

        return { kind: "finished", output: {}, costUsd: 0 }
      },
    }

    return new Engine({ log, executors: { ...basicExecutors, script, human: new HumanExecutor(channels) }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-human-end-"))), channels, sleep: async () => {} })
  }

  const of = (runId: string, kind: string, nodeId?: string) => log.read(runId).filter(e => e.kind === kind && (nodeId === undefined || ("nodeId" in e && e.nodeId === nodeId)))
  const seqOf = (runId: string, kind: string, nodeId: string) => of(runId, kind, nodeId)[0]!.seq

  // As in the incident: ask leads on to the End, and the Run reached that End another way while ask still waited.
  it("finishes a Run that reaches, on another branch, an End its waiting human Node leads to, and closes its asks", async () => {
    const f = flow([ask, script("work"), end("done")], [
      { id: "s-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } },
      { id: "s-work", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } },
      { id: "work-done", from: { node: "work", port: "out" }, to: { node: "done", port: "in" } },
      { id: "ask-done", from: { node: "ask", port: "answered" }, to: { node: "done", port: "in" } },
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

    // Nothing reads the Run as still waiting on ask: not its state, and not an engine that picks it up after a restart.
    expect(new RunState(f, runId, log.read(runId)).waiting()).toEqual([])
    const restarted = engine()
    restarted.adopt(f, runId)
    expect(restarted.waiting(runId)).toEqual([])
    expect((await restarted.run(runId)).status).not.toBe("waiting")
    expect(of(runId, "node.waiting", "ask")).toHaveLength(1)
    expect(of(runId, "run.waiting")).toEqual([])
  })

  // As fl0-ticket-to-pr's board-start → end-started beside install → … → ask, and bug-to-pr's the same: a side branch's End doesn't end the Run, whichever branch is faster.
  describe("a side branch's End, which the waiting Node doesn't lead to", () => {
    // start → side → started, beside start → before → ask → done.
    const sided = (side: string, before: string) =>
      flow([script(side), end("started"), script(before), ask, end("done")], [
        { id: "s-side", from: { node: "start", port: "out" }, to: { node: side, port: "in" } },
        { id: "side-started", from: { node: side, port: "out" }, to: { node: "started", port: "in" } },
        { id: "s-before", from: { node: "start", port: "out" }, to: { node: before, port: "in" } },
        { id: "before-ask", from: { node: before, port: "out" }, to: { node: "ask", port: "in" } },
        { id: "ask-done", from: { node: "ask", port: "answered" }, to: { node: "done", port: "in" } },
      ])

    it("keeps the Run waiting when it was reached before the wait began", async () => {
      const f = sided("side", "slow-work")
      const e = engine()
      const runId = e.start(f, {})
      const ran = e.run(runId)
      await vi.waitFor(() => expect(of(runId, "node.finished", "started")).toHaveLength(1))
      release()

      expect((await ran).status).toBe("waiting")
      expect(seqOf(runId, "node.finished", "started")).toBeLessThan(seqOf(runId, "node.waiting", "ask"))
      expect(chat.closed).toEqual([])
      expect(await e.answer(runId, "ask", "go")).toMatchObject({ status: "succeeded" })
      expect(of(runId, "node.finished", "done")).toHaveLength(1)
    })

    it("keeps the Run waiting when it was reached after the wait began, as from a slow side branch", async () => {
      const f = sided("slow-side", "work")
      const e = engine()
      const runId = e.start(f, {})
      const ran = e.run(runId)
      await vi.waitFor(() => expect(of(runId, "node.waiting", "ask")).toHaveLength(1))
      release()

      expect((await ran).status).toBe("waiting")
      expect(seqOf(runId, "node.finished", "started")).toBeGreaterThan(seqOf(runId, "node.waiting", "ask"))
      expect(chat.closed).toEqual([])
      expect(await e.answer(runId, "ask", "go")).toMatchObject({ status: "succeeded" })
    })
  })

  it("makes a human Node visited again wait for a new answer, not one given to its earlier wait", async () => {
    // start → ask → work → ask once more, then work → done.
    const f = flow([ask, script("work"), end("done")], [
      { id: "s-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } },
      { id: "ask-work", from: { node: "ask", port: "answered" }, to: { node: "work", port: "in" } },
      { id: "work-ask", from: { node: "work", port: "out" }, to: { node: "ask", port: "in" }, when: "edges.`work-ask`.traversals < 1" },
      { id: "work-done", from: { node: "work", port: "out" }, to: { node: "done", port: "in" }, when: "edges.`work-ask`.traversals >= 1" },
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

  // Answers and timeouts are bound to a wait that existed when they were given, so one sent while the Run is still on its way to the wait takes nothing.
  it("refuses an answer or a timeout given before the human Node waited, though it waits by the time their turn comes", async () => {
    const f = flow([script("slow-work"), ask], [{ id: "s-work", from: { node: "start", port: "out" }, to: { node: "slow-work", port: "in" } }, { id: "work-ask", from: { node: "slow-work", port: "out" }, to: { node: "ask", port: "in" } }])
    const e = engine()
    const runId = e.start(f, {})
    const ran = e.run(runId)
    await vi.waitFor(() => expect(calls).toEqual(["slow-work"]))

    const early = e.answer(runId, "ask", "too soon")
    const timedOut = e.timeout(runId, "ask")
    release()

    expect((await ran).status).toBe("waiting")
    await expect(early).rejects.toThrow(NotWaitingError)
    expect(await timedOut).toBeUndefined()
    expect(of(runId, "node.answered")).toEqual([])
    expect(of(runId, "node.timed-out")).toEqual([])
    expect(new RunState(f, runId, log.read(runId)).waiting().map(w => w.nodeId)).toEqual(["ask"])
  })

  // The 8b634a53 sequence: ask waits at 08:10 and again at 08:23, the Run is stopped, retried from onpr, waits, and is answered on the canvas and on chat at once.
  // Pins behaviour that already held: it passes on the base too, so it doesn't reproduce the incident's second start of ask, whose cause is unknown.
  it("waits once at a human Node after a Run that waited there twice and was stopped is retried from a Node before it, and doesn't start it again once answered", async () => {
    // start → onpr → ask → work → done
    const f = flow([script("onpr"), ask, script("work"), end("done")], [
      { id: "s-onpr", from: { node: "start", port: "out" }, to: { node: "onpr", port: "in" } },
      { id: "onpr-ask", from: { node: "onpr", port: "out" }, to: { node: "ask", port: "in" } },
      { id: "ask-work", from: { node: "ask", port: "answered" }, to: { node: "work", port: "in" } },
      { id: "work-done", from: { node: "work", port: "out" }, to: { node: "done", port: "in" } },
    ])
    const e = engine()
    const runId = e.start(f, {})
    expect((await e.run(runId)).status).toBe("waiting")
    // The second wait: stopped and retried from onpr, ask waits again; then a restart picks the Run up before it is stopped once more.
    expect(await e.stop(runId, "stopped by alex")).toMatchObject({ status: "stopped" })
    const second = await e.retry(runId, { from: "onpr", by: "alex" })
    if (second.kind !== "retrying") throw new Error(second.reason)
    expect(await second.done).toMatchObject({ status: "waiting" })
    expect(of(runId, "node.waiting", "ask")).toHaveLength(2)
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
    expect(new RunState(f, runId, log.read(runId)).ready().map(n => n.id)).toEqual([])

    // One answer through the listener and one straight to answer(), as a chat reply and the canvas at once: the first wins, the other is refused.
    const heard: Promise<unknown>[] = []
    later.listen(runId, "ask", outcome => heard.push(outcome.catch(err => err)))
    const ref = (after("node.waiting")[0] as { asks: { ref: unknown }[] }).asks[0]!.ref
    const canvas = later.answer(runId, "ask", "c").catch(err => err)
    chat.answer(ref as never, "c", "sam")
    const outcomes = await Promise.all([canvas, ...heard])

    expect(outcomes.filter(o => o instanceof NotWaitingError)).toHaveLength(1)
    expect(outcomes).toContainEqual(expect.objectContaining({ status: "succeeded" }))
    expect(after("node.answered")).toHaveLength(1)
    expect(after("node.started")).toHaveLength(1)
    expect(calls).toEqual(["onpr", "onpr", "onpr", "work"])
  })
})

describe("RunState.unsettled", () => {
  const f = flow([ask, script("work")], [
    { id: "s-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } },
    { id: "ask-work", from: { node: "ask", port: "answered" }, to: { node: "work", port: "in" } },
    { id: "work-ask", from: { node: "work", port: "out" }, to: { node: "ask", port: "in" } },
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
