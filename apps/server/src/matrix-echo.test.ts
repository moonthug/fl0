import { readFileSync } from "node:fs"
import { MatrixClient, createMatrix } from "@fl0/adapters"
import { fakeHomeserver } from "@fl0/adapters/testing"
import { Engine, MemoryEventLog, StoreExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { Flow, validateFlow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { adapters as catalog } from "./adapters.ts"

// A fixture, not a shipped Flow, so `pnpm fl0 watch` doesn't start watching Matrix for everyone.
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"))
const flowJson = fixture("matrix-echo.json")
// Run by hand against a real test room: pnpm fl0 run apps/server/src/fixtures/matrix-smoke.json room='#room:server'
const smokeJson = fixture("matrix-smoke.json")

function fakeEngine() {
  const hs = fakeHomeserver()
  const matrix = createMatrix({ client: async () => new MatrixClient({ homeserver: hs.homeserver, token: hs.token }, hs.fetch) })
  const workspaces: Workspaces = { open: async () => ({ type: "shared", path: process.cwd() }), close: async () => ({ removed: false }) }
  const engine = new Engine({ log: new MemoryEventLog(), workspaces, executors: { ...basicExecutors, store: new StoreExecutor({ matrix }) } })
  return { hs, engine }
}

describe("matrix-smoke", () => {
  it("validates, then posts a message, replies to it and reacts ✅", async () => {
    expect(validateFlow(smokeJson, { adapters: catalog })).toMatchObject({ ok: true })
    const { hs, engine } = fakeEngine()
    const runId = engine.start(Flow.parse(smokeJson), { room: "#fl0:fake.server" })

    expect(await engine.run(runId)).toMatchObject({ status: "succeeded" })
    const [post, reply, reaction] = hs.timeline
    expect(post).toMatchObject({ room: hs.rooms.plain, type: "m.room.message", content: { format: "org.matrix.custom.html" } })
    expect(reply).toMatchObject({ content: { "m.relates_to": { "m.in_reply_to": { event_id: post!.event_id } } } })
    expect(reaction).toMatchObject({ type: "m.reaction", content: { "m.relates_to": { event_id: post!.event_id, key: "✅" } } })
  })
})

describe("matrix-echo", () => {
  it("validates against the real adapter catalog", () => {
    expect(validateFlow(flowJson, { adapters: catalog })).toMatchObject({ ok: true })
  })

  it("rejects an event the matrix adapter doesn't have", () => {
    const f = structuredClone(flowJson)
    f.nodes[0].event = "message.sent"
    const result = validateFlow(f, { adapters: catalog })
    expect(result.ok ? [] : result.issues).toEqual([
      { path: "nodes.asked.event", message: 'matrix has no trigger "message.sent"; it has: message.received' },
    ])
  })

  it("replies in thread and reacts ✅ to the message that started the Run", async () => {
    const { hs, engine } = fakeEngine()
    const asked = hs.postAs("@ann:fake.server", { body: "!fl0 go" })
    const runId = engine.start(Flow.parse(flowJson), { room: hs.rooms.plain, sender: "@ann:fake.server", body: "!fl0 go", eventId: asked })

    expect(await engine.run(runId)).toMatchObject({ status: "succeeded" })
    const [reply, reaction] = hs.timeline.slice(1)
    expect(reply).toMatchObject({
      type: "m.room.message",
      content: {
        body: "Heard @ann:fake.server: !fl0 go",
        "m.relates_to": { rel_type: "m.thread", event_id: asked, "m.in_reply_to": { event_id: asked } },
      },
    })
    expect(reaction).toMatchObject({ type: "m.reaction", content: { "m.relates_to": { rel_type: "m.annotation", event_id: asked, key: "✅" } } })
  })
})
