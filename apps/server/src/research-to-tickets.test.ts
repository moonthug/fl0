import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { RocketChatClient, createItsaplan, createRocketChat } from "@fl0/adapters"
import { fakePlan, fakeRocketChat } from "@fl0/adapters/testing"
import { Engine, type Executor, HumanExecutor, MemoryEventLog, type NodeResult, StoreExecutor, type Workspaces, basicExecutors, channelRegistry } from "@fl0/engine"
import { Flow, type HumanAnswer, renderTemplate, validateFlow } from "@fl0/graph"
import { afterEach, describe, expect, it } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/fl0-research-to-tickets.json", import.meta.url), "utf8"))

const [BACKLOG, TODO, IN_PROGRESS, DONE] = [100, 101, 102, 103]
const [NOT_PROGRESSED, FEATURE, RESEARCH] = [207, 300, 302]
const KEY = "TST-1"

const ticket = (title: string, more: object = {}) => ({ title, what: `${title}, briefly`, description: `Build ${title}.`, labels: ["engine"], ui: false, blockedBy: [], delegate: "fl0-bot", ...more })
const plan = (tickets: object[], needed = false) => ({ summary: "Split by slice.", design: { needed, brief: needed ? "A panel." : "" }, tickets })
const designsOf = (names: string[]) => ({
  designs: names.map(name => ({ name, title: `Panel ${name}`, description: `How ${name} looks.` })),
  recommended: "B", why: "It is the quietest.",
})

const folders: string[] = []

// The real Flow, store nodes and channels over a fake board; the agents are stand-ins, and drawing leaves a picture of each design in the folder its prompt names.
async function setup(planned: object, { initiative = true, drawn = ["A", "B", "C"] } = {}) {
  const board = fakePlan()
  const research = board.add({ title: "Replay a Run", description: "Why replay.", columnId: TODO, typeId: RESEARCH, labelIds: [203] })
  if (initiative) {
    const made = (await board.client.call("create_initiative", { projectKey: "TST", title: "Replay a Run" })) as { id: number }
    research.initiativeId = made.id
  }

  const workspace = mkdtempSync(join(tmpdir(), "fl0-research-"))
  folders.push(workspace)
  const rc = fakeRocketChat()
  const rocketchat = createRocketChat({ client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket), onError: () => {} })
  const adapters = { itsaplan: createItsaplan({ client: async () => board.client }), rocketchat }
  const channels = channelRegistry(adapters)

  const prompts: Record<string, string[]> = { plan: [], design: [] }
  const agent: Executor<"agent"> = {
    run: async (node, ctx): Promise<NodeResult> => {
      const prompt = renderTemplate(node.prompt, ctx.data)
      prompts[node.id]!.push(prompt)
      if (node.id === "design") {
        const dir = join(workspace, /`(\.fl0\/designs\/round-\d+)\/`/.exec(prompt)![1]!)
        mkdirSync(dir, { recursive: true })
        for (const name of drawn) writeFileSync(join(dir, `${name}.png`), `${name} ${prompts.design!.length}`)
      }

      return { kind: "finished", output: node.id === "design" ? designsOf(drawn) : planned, sessionId: ctx.runId }
    },
  }
  const script: Executor<"script"> = { run: async () => ({ kind: "finished", output: { exitCode: 0, stdout: "" } }) }
  const workspaces: Workspaces = { open: async () => ({ type: "shared", path: workspace }), close: async () => ({ removed: false }) }

  const log = new MemoryEventLog()
  const engine = new Engine({ log, workspaces, channels, executors: { ...basicExecutors, agent, script, store: new StoreExecutor(adapters), human: new HumanExecutor(channels) } })
  const flow = Flow.parse(JSON.parse(JSON.stringify(flowJson).replaceAll('"project":"FL0"', '"project":"TST"').replaceAll('"from":"Backlog"', '"from":"Ideas"').replaceAll('"from":"Todo"', '"from":"Ready"')))
  const { issue } = await adapters.itsaplan.ops.readIssue!.run({ key: KEY }, { key: "t", signal: new AbortController().signal }) as { issue: object }
  const runId = engine.start(flow, { issue })
  const first = await engine.run(runId)

  const end = () => log.read(runId).flatMap(e => (e.kind === "node.finished" && e.nodeId.startsWith("end-") ? [e.nodeId] : []))[0]
  const answer = (nodeId: string, value: HumanAnswer) => engine.answer(runId, nodeId, value, undefined, { by: "Sam" })
  const asked = () => rc.messages.filter(m => m.u._id === rc.bot._id && !m.tmid).map(m => m.msg)

  const pictures = () => rc.messages.flatMap(m => (m.attachments ? [m.attachments] : []))

  return { board, research, pictures, prompts, first, answer, asked, end, made: () => board.issues.slice(1) }
}

describe("fl0-research-to-tickets", () => {
  afterEach(() => folders.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })))

  it("takes research tickets from Todo one at a time, which Ticket to PR leaves alone, and validates", () => {
    const adapters = { itsaplan: createItsaplan({ client: async () => fakePlan().client }), rocketchat: createRocketChat({ client: async () => { throw new Error("offline") } }) }
    const ticketToPr = JSON.parse(readFileSync(new URL("../../../flows/fl0-ticket-to-pr.json", import.meta.url), "utf8"))

    expect(flowJson.nodes[0]).toMatchObject({ event: "issue.queue", config: { type: "Research", concurrency: "1" } })
    expect(ticketToPr.nodes[0].config).toMatchObject({ exceptType: "Research" })
    expect(validateFlow(flowJson, { adapters })).toMatchObject({ ok: true })
  })

  it("asks first, and a skip puts the ticket back in the Backlog with its initiative still proposed", async () => {
    const { board, research, prompts, first, answer, asked, end } = await setup(plan([ticket("Log")]))

    expect(first).toMatchObject({ status: "waiting" })
    expect(asked()[0]).toContain("Why replay.")
    expect(await answer("ask", { next: "skip" })).toMatchObject({ status: "succeeded" })

    expect(end()).toBe("end-skipped")
    expect(research.columnId).toBe(BACKLOG)
    expect(board.initiatives[0]!.status).toBe("proposed")
    expect(prompts.plan).toEqual([])
  })

  it("a decline labels and archives the ticket, and cancels its initiative", async () => {
    const { board, research, answer, end, made } = await setup(plan([ticket("Log")]))
    expect(await answer("ask", { next: "decline" })).toMatchObject({ status: "succeeded" })

    expect(end()).toBe("end-declined")
    expect(research).toMatchObject({ archived: true, labelIds: [203, NOT_PROGRESSED] })
    expect(board.initiatives).toMatchObject([{ status: "canceled" }])
    expect(made()).toEqual([])
  })

  it("progress makes the tickets in the same initiative, each a Feature and none a subtask, and leaves them in the Backlog without asking again", async () => {
    const { board, research, prompts, answer, asked, end, made } = await setup(plan([ticket("Log, and read it"), ticket("Replay", { blockedBy: ["#0", KEY] }), ticket("Flow", { delegate: undefined })]))
    expect(await answer("ask", { next: "progress" })).toMatchObject({ status: "succeeded" })

    expect(end()).toBe("end-tickets")
    expect(prompts.design).toEqual([])
    expect(made().map(i => [i.title, i.columnId, i.initiativeId, i.parent])).toEqual(["Log, and read it", "Replay", "Flow"].map(t => [t, BACKLOG, 700, undefined]))
    expect(made().map(i => i.typeId)).toEqual([FEATURE, FEATURE, FEATURE])
    expect(research.columnId).toBe(DONE)
    expect(board.initiatives).toMatchObject([{ status: "active" }])

    expect(asked()).toHaveLength(2)
    expect(asked().at(-1)).toContain("**TST-3** Replay, briefly _(after TST-2, TST-1)_")
    expect(asked().at(-1)).toContain("**TST-4** Flow, briefly _(by hand)_")
  })

  it("links each ticket to what blocks it, so the queue takes them in build order once they are in Todo", async () => {
    const { board, answer, made } = await setup(plan([ticket("Log"), ticket("Replay", { blockedBy: ["#0"] }), ticket("Canvas", { blockedBy: ["#1"] })]))
    await answer("ask", { next: "progress" })
    made().forEach(i => (i.columnId = TODO))

    const { nextIssue } = createItsaplan({ client: async () => board.client }).ops
    const next = async () => ((await nextIssue!.run({ project: "TST", state: "unstarted" }, { key: "t", signal: new AbortController().signal })) as { issue?: { key: string } }).issue?.key
    for (const built of made()) {
      expect(await next()).toBe(built.identifier)
      built.columnId = DONE
    }
  })

  it("makes an initiative for research that had none", async () => {
    const { board, research, answer, made } = await setup(plan([ticket("Log")]), { initiative: false })
    await answer("ask", { next: "progress" })

    expect(board.initiatives).toMatchObject([{ title: "Replay a Run", status: "active" }])
    expect([research, ...made()].map(i => i.initiativeId)).toEqual([700, 700])
  })

  it("shows designs on the ticket when the UI changes, and puts the one picked on the UI tickets only", async () => {
    const { board, research, answer, made } = await setup(plan([ticket("Engine"), ticket("Panel", { ui: true })], true))
    await answer("ask", { next: "progress" })

    expect(research.columnId).toBe(IN_PROGRESS)
    expect(made()).toEqual([])
    expect(board.attachments.map(a => a.filename[0])).toEqual(["A", "B", "C"])
    expect(board.comments.some(c => c.body.includes(`**A: Panel A**\n\nHow A looks.\n\n![A](${board.attachments[0]!.url})`))).toBe(true)

    await answer("pick-design", { design: "C", notes: "smaller" })
    const [engine, panel] = made()
    expect(engine!.description).not.toContain("Design")
    expect(panel!.description).toContain("**Design** (C on TST-1, picked by a person): Panel C\n\nHow C looks.")
    expect(panel!.description).toContain(board.attachments[2]!.url)
    expect(panel!.description).toContain("Notes on it: smaller")
  })

  it("offers every design drawn, however many past three, and never fewer", async () => {
    const drawn = ["A", "B", "C", "D", "E"]
    const { board, answer, asked, pictures, made } = await setup(plan([ticket("Panel", { ui: true })], true), { drawn })
    await answer("ask", { next: "progress" })

    expect(board.attachments.map(a => a.filename[0])).toEqual(drawn)
    // The room shows them too, in one message just before the question.
    expect(pictures()).toEqual([drawn.map((name, i) => ({ title: `${name}: Panel ${name}`, title_link: board.attachments[i]!.url, image_url: board.attachments[i]!.url }))])
    expect(asked().at(-2)).toBe("Designs for TST-1 (Replay a Run)")
    expect(asked().at(-1)).toContain("one of: A, B, C, D, E, none")
    await expect(answer("pick-design", { design: "E", notes: "-" })).resolves.toMatchObject({ status: "succeeded" })
    expect(made()[0]!.description).toContain("**Design** (E on TST-1, picked by a person): Panel E")

    const { designs } = flowJson.nodes.find((n: { id: string }) => n.id === "design").output.properties
    expect(designs).toMatchObject({ minItems: 3 })
    expect(designs).not.toHaveProperty("maxItems")
  })

  it("draws more from the notes when none is picked, and says the design isn't settled after the third time", async () => {
    const { board, prompts, answer, made } = await setup(plan([ticket("Panel", { ui: true })], true))
    await answer("ask", { next: "progress" })
    await answer("pick-design", { design: "none", notes: "too busy" })

    expect(prompts.design).toHaveLength(2)
    expect(prompts.design![1]).toContain("too busy")
    expect(board.attachments).toHaveLength(6)

    await answer("pick-design", { design: "none", notes: "-" })
    await answer("pick-design", { design: "none", notes: "-" })
    expect(prompts.design).toHaveLength(3)
    expect(made()[0]!.description).toContain("**Design:** not settled.")
  })
})
