import { RocketChatClient, createRocketChat } from "@fl0/adapters"
import { fakeRocketChat } from "@fl0/adapters/testing"
import { Engine, HumanExecutor, MemoryEventLog, StoreExecutor, type Workspaces, basicExecutors, channelRegistry } from "@fl0/engine"
import { Flow, validateFlow } from "@fl0/graph"
import { describe, expect, it, vi } from "vitest"
import { adapters as catalog } from "./adapters.ts"

const at = { x: 0, y: 0 }

// Asks on Rocket.Chat and the canvas; an answer posts what was heard, a timeout says so.
const flowJson = {
  id: "rocketchat-ask",
  name: "Rocket.Chat ask",
  version: 1,
  policy: { budgetUsd: 0.1 },
  workspace: { type: "shared" },
  nodes: [
    { id: "start", type: "trigger", label: "Go", source: "manual", ...at },
    {
      id: "ask",
      type: "human",
      label: "Ship?",
      question: "Ship {{trigger.name}}?",
      timeoutMin: 30,
      channels: [{ type: "rocketchat", room: "#fl0" }, { type: "ui" }],
      ...at,
    },
    { id: "heard", type: "store", label: "Heard", adapter: "rocketchat", op: "sendMessage", args: { room: "#fl0", text: "Heard {{nodes.ask.output.by}}: {{nodes.ask.output.answer}}" }, ...at },
    { id: "late", type: "store", label: "Late", adapter: "rocketchat", op: "sendMessage", args: { room: "#fl0", text: "Nobody answered" }, ...at },
    { id: "answered", type: "end", label: "Answered", ...at },
    { id: "timed-out", type: "end", label: "Timed out", ...at },
  ],
  edges: [
    { id: "start-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } },
    { id: "ask-heard", from: { node: "ask", port: "answered" }, to: { node: "heard", port: "in" } },
    { id: "ask-late", from: { node: "ask", port: "timeout" }, to: { node: "late", port: "in" } },
    { id: "heard-answered", from: { node: "heard", port: "out" }, to: { node: "answered", port: "in" } },
    { id: "late-timed-out", from: { node: "late", port: "out" }, to: { node: "timed-out", port: "in" } },
  ],
}

function fakeEngine() {
  const rc = fakeRocketChat()
  rc.setName("alexId", "Alex")
  const rocketchat = createRocketChat({
    client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket),
    onError: () => {},
  })
  const workspaces: Workspaces = { open: async () => ({ type: "shared", path: process.cwd() }), close: async () => ({ removed: false }) }
  const log = new MemoryEventLog()
  const channels = channelRegistry({ rocketchat })
  const engine = new Engine({ log, workspaces, channels, executors: { ...basicExecutors, store: new StoreExecutor({ rocketchat }), human: new HumanExecutor(channels) } })
  return { rc, engine, log }
}

// Starts the Flow and returns the question it posted, once the run waits on it.
async function asked({ engine, rc }: ReturnType<typeof fakeEngine>) {
  const runId = engine.start(Flow.parse(flowJson), { name: "v2" })
  expect((await engine.run(runId)).status).toBe("waiting")
  const ref = engine.waiting(runId)[0]!.asks.find(a => a.channel === "rocketchat")!.ref as { roomId: string; msgId: string }
  expect(rc.messages.find(m => m._id === ref.msgId)).toMatchObject({ rid: rc.rooms.plain, msg: "Ship v2?\n\nReply in this thread to answer." })
  return { runId, ref }
}

const thread = (rc: ReturnType<typeof fakeRocketChat>, msgId: string) => rc.messages.filter(m => m.tmid === msgId).map(m => m.msg)

describe("a Flow asking on rocketchat", () => {
  it("validates against the real adapter catalog", () => {
    expect(validateFlow(flowJson, { adapters: catalog })).toMatchObject({ ok: true })
  })

  it("asks, hears a thread reply and takes the answered port", async () => {
    const s = fakeEngine()
    const { runId, ref } = await asked(s)
    const outcomes: Promise<unknown>[] = []
    const stop = s.engine.listen(runId, "ask", o => outcomes.push(o))
    await vi.waitFor(() => expect(s.rc.openSockets()).toBe(1))

    s.rc.replyInThread(s.rc.bot._id, ref.msgId, "fl0 talking")
    s.rc.postAs("alexId", "outside the thread")
    s.rc.replyInThread("alexId", ref.msgId, "yes")
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))
    expect(await outcomes[0]).toMatchObject({ status: "succeeded" })
    expect(s.log.read(runId).find(e => e.kind === "node.finished" && e.nodeId === "ask")).toMatchObject({ output: { answer: "yes", channel: "rocketchat", by: "Alex" } })
    expect(s.rc.messages.at(-1)).toMatchObject({ rid: s.rc.rooms.plain, msg: "Heard Alex: yes" })
    expect(s.log.read(runId).some(e => e.kind === "node.started" && e.nodeId === "late")).toBe(false)
    stop()
    await vi.waitFor(() => expect(s.rc.openSockets()).toBe(0))
  })

  it("closes its thread with how the question was answered elsewhere", async () => {
    const s = fakeEngine()
    const { runId, ref } = await asked(s)

    expect(await s.engine.answer(runId, "ask", "no", undefined, { channel: "ui", by: "sam" })).toMatchObject({ status: "succeeded" })
    await vi.waitFor(() => expect(thread(s.rc, ref.msgId)).toEqual(["Answered on ui by sam: no"]))
  })

  it("closes its thread when nobody answers in time, and takes the timeout port", async () => {
    const s = fakeEngine()
    const { runId, ref } = await asked(s)

    expect(await s.engine.timeout(runId, "ask")).toMatchObject({ status: "succeeded" })
    await vi.waitFor(() => expect(thread(s.rc, ref.msgId)).toEqual(["No answer in time"]))
    expect(s.rc.messages.some(m => m.msg === "Nobody answered")).toBe(true)
  })
})
