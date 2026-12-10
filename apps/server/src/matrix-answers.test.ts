import { readFileSync } from "node:fs"
import { MatrixClient, createItsaplan, createMatrix } from "@fl0/adapters"
import { fakeHomeserver, fakePlan } from "@fl0/adapters/testing"
import { Engine, MemoryEventLog, StoreExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { Flow, renderTemplate, validateFlow } from "@fl0/graph"
import { describe, expect, it } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-matrix-answers.json", import.meta.url), "utf8"))
const ticketToPr = JSON.parse(readFileSync(new URL("../../../flows/fl0-ticket-to-pr.json", import.meta.url), "utf8"))
const matrixAsk = ticketToPr.nodes.find((n: { id: string }) => n.id === "matrix-ask")
const BLOCKED = 106
const READY = 101
const IN_PROGRESS = 102

function setup(columnId = BLOCKED) {
  const plan = fakePlan()
  const issue = plan.add({ title: "Add a --quiet flag", columnId })
  const hs = fakeHomeserver()
  const matrix = createMatrix({ client: async () => new MatrixClient({ homeserver: hs.homeserver, token: hs.token }, hs.fetch), pollIntervalSec: 3600 })
  const adapters = { itsaplan: createItsaplan({ client: async () => plan.client }), matrix }
  const workspaces: Workspaces = { open: async () => ({ type: "shared", path: process.cwd() }), close: async () => ({ removed: false }) }
  const engine = new Engine({ log: new MemoryEventLog(), workspaces, executors: { ...basicExecutors, store: new StoreExecutor(adapters) } })

  // The question as fl0-ticket-to-pr posts it, so a change to its wording that this Flow can't read fails here.
  const ask = async () => {
    const data = { trigger: { issue: { key: issue.identifier, title: issue.title } }, nodes: { triage: { output: { question: "Quiet for errors too?" } } } }
    const send = matrix.ops.sendMessage!

    return (await send.run(send.input.parse({ room: hs.rooms.plain, markdown: renderTemplate(matrixAsk.args.markdown, data) }))) as { eventId: string }
  }
  // Someone's answer in the thread under root, and the run it starts.
  const answer = (root: string, body = "Yes, errors too.") => {
    const thread = { "m.relates_to": { rel_type: "m.thread", event_id: root, is_falling_back: true, "m.in_reply_to": { event_id: root } } }
    const eventId = hs.postAs("@alex:fake.server", { body, ...thread })
    const runId = engine.start(Flow.parse(flowJson), { room: hs.rooms.plain, sender: "@alex:fake.server", body, eventId, threadRoot: root })

    return engine.run(runId)
  }
  const replies = () => hs.timeline.filter(e => e.sender === hs.bot && e.content["m.relates_to"]).map(e => e.content.body)

  return { plan, hs, issue, adapters, ask, answer, replies }
}

describe("fl0-matrix-answers", () => {
  it("validates against the real adapters", () => {
    const { adapters } = setup()

    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })
  })

  it("watches #fl0 for thread replies only", () => {
    expect(flowJson.nodes[0].config).toEqual({ room: matrixAsk.args.room, threadsOnly: "true" })
  })

  it("asks for the answer in the thread", () => {
    expect(matrixAsk.args.markdown).toMatch(/Reply in this thread to answer\.$/)
  })

  it("puts an answer to fl0's question on the ticket, moves it from Blocked to Todo and says so in the thread", async () => {
    const { plan, ask, answer, replies } = setup()
    const { eventId } = await ask()

    expect(await answer(eventId)).toMatchObject({ status: "succeeded" })
    expect(plan.calls.find(c => c.tool === "add_comment")!.args.body).toBe("Answer from @alex:fake.server on Matrix: Yes, errors too.")
    expect(plan.issues[0]!.columnId).toBe(READY)
    expect(replies()).toEqual(["Thanks, TST-1 is back in Todo."])
  })

  it("only notes a later answer on a ticket that has left Blocked", async () => {
    const { plan, ask, answer, replies } = setup(IN_PROGRESS)
    const { eventId } = await ask()

    expect(await answer(eventId)).toMatchObject({ status: "succeeded" })
    expect(plan.calls.some(c => c.tool === "add_comment")).toBe(true)
    expect(plan.issues[0]!.columnId).toBe(IN_PROGRESS)
    expect(replies()).toEqual(["Thanks, that's on TST-1. It isn't Blocked, so it stays where it is."])
  })

  it("does nothing with a reply to someone else's message, even one worded like fl0's", async () => {
    const { plan, hs, answer, replies } = setup()
    const root = hs.postAs("@mallory:fake.server", { body: "TST-1 needs an answer before fl0 can build it" })

    expect(await answer(root)).toMatchObject({ status: "succeeded" })
    expect(plan.calls.filter(c => c.tool !== "get_project" && c.tool !== "list_issues")).toEqual([])
    expect(replies()).toEqual([])
  })

  it("does nothing with a reply to a message of fl0's that isn't a question", async () => {
    const { plan, adapters, hs, answer, replies } = setup()
    const send = adapters.matrix.ops.sendMessage!
    const { eventId } = (await send.run(send.input.parse({ room: hs.rooms.plain, markdown: "fl0 v0.12 is watching" }))) as { eventId: string }

    expect(await answer(eventId)).toMatchObject({ status: "succeeded" })
    expect(plan.calls).toEqual([])
    expect(replies()).toEqual([])
  })
})
