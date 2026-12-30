import { describe, expect, it } from "vitest"
import { answer, ANSWER_BLOCK, ask, close, formValue, formView, readAnswerBlock } from "../app/src/handlers"
import { checkSecret } from "../app/src/auth"
import type { Block, Ports, Question } from "../app/src/ports"

const SECRET = "s3cret-value"
const FORM = { kind: "form" as const, fields: [{ name: "env", label: "Environment", choices: ["dev", "prod"] }, { name: "note", label: "Note" }] }

// Hand-rolled stand-ins for the room reader, message creator/updater and persistence.
function fakes() {
  const store = new Map<string, Question>()
  const messages: { id: string; roomId: string; text: string; blocks: Block[]; threadId?: string }[] = []
  const rooms: Record<string, string> = { "#fl0": "Room1", Room1: "Room1" }
  let seq = 0
  const ports: Ports = {
    store: { get: async id => (store.has(id) ? JSON.parse(JSON.stringify(store.get(id))) : undefined), set: async (id, q) => void store.set(id, JSON.parse(JSON.stringify(q))) },
    room: async ref => rooms[ref],
    post: async m => {
      const id = `msg${++seq}`
      messages.push({ id, ...m })
      return id
    },
    update: async (id, m) => {
      const found = messages.find(x => x.id === id)
      if (!found) throw new Error(`no message ${id}`)
      Object.assign(found, m)
    },
  }
  return { ports, store, messages }
}

const elements = (blocks: Block[]) => blocks.flatMap(b => (b.type === "actions" ? (b.elements as Block[]) : []))
const alex = { id: "U1", username: "alex", name: "Alex Smith" }

describe("checkSecret", () => {
  it("refuses a missing or wrong header, and a missing setting", () => {
    expect(checkSecret({}, SECRET)?.status).toBe(401)
    expect(checkSecret({ "x-fl0-secret": "nope" }, SECRET)?.status).toBe(401)
    expect(checkSecret({ "x-fl0-secret": "" }, "")?.status).toBe(401)
    expect(checkSecret({ "x-fl0-secret": SECRET }, undefined)?.status).toBe(401)
  })

  it("lets the right secret through", () => {
    expect(checkSecret({ "x-fl0-secret": SECRET }, SECRET)).toBeUndefined()
  })
})

describe("ask", () => {
  it("posts a choice with a button per choice and returns the room and message id", async () => {
    const f = fakes()
    const res = await ask(f.ports, { room: "#fl0", question: "Ship it?", options: { kind: "choice", choices: ["Yes", "No"] } })

    expect(res).toEqual({ status: 200, content: { roomId: "Room1", msgId: "msg1" } })
    const posted = f.messages[0]!
    expect(posted).toMatchObject({ roomId: "Room1", text: "Ship it?" })
    expect(posted.threadId).toBeUndefined()
    expect(elements(posted.blocks)).toEqual([
      expect.objectContaining({ type: "button", actionId: "fl0.choose", value: "Yes", text: expect.objectContaining({ text: "Yes" }) }),
      expect.objectContaining({ type: "button", actionId: "fl0.choose", value: "No", text: expect.objectContaining({ text: "No" }) }),
    ])
    expect(f.store.get("msg1")).toMatchObject({ roomId: "Room1", answered: false })
  })

  it("posts a form with one Answer button and stores its fields", async () => {
    const f = fakes()
    await ask(f.ports, { room: "Room1", question: "Where?", options: FORM })

    expect(elements(f.messages[0]!.blocks)).toEqual([expect.objectContaining({ type: "button", actionId: "fl0.form", text: expect.objectContaining({ text: "Answer…" }) })])
    expect(f.store.get("msg1")).toEqual({ roomId: "Room1", question: "Where?", options: FORM, answered: false })
  })

  it("gives 404 for an unknown room and 400 for a bad body", async () => {
    const f = fakes()
    expect((await ask(f.ports, { room: "#nowhere", question: "Q", options: { kind: "choice", choices: ["a"] } })).status).toBe(404)
    for (const body of [undefined, {}, { room: "#fl0", question: "" , options: { kind: "choice", choices: ["a"] } }, { room: "#fl0", question: "Q", options: { kind: "choice", choices: [] } }, { room: "#fl0", question: "Q", options: { kind: "form", fields: [{ name: "a" }] } }, { room: "#fl0", question: "Q" }]) {
      expect((await ask(f.ports, body)).status).toBe(400)
    }
    expect(f.messages).toEqual([])
  })
})

describe("formView", () => {
  it("opens a modal with a select for a field with choices and a text input otherwise", async () => {
    const f = fakes()
    await ask(f.ports, { room: "#fl0", question: "Where?", options: FORM })
    const view = await formView(f.ports, "msg1")

    expect(view).toMatchObject({ id: "fl0.form:msg1", title: { text: "Where?" } })
    expect(view!.blocks).toEqual([
      expect.objectContaining({ type: "input", blockId: "env", label: expect.objectContaining({ text: "Environment" }), element: expect.objectContaining({ type: "static_select", actionId: "env", options: [expect.objectContaining({ value: "dev" }), expect.objectContaining({ value: "prod" })] }) }),
      expect.objectContaining({ type: "input", blockId: "note", element: expect.objectContaining({ type: "plain_text_input", actionId: "note" }) }),
    ])
  })

  it("prefills each field with its value, ignoring a value that isn't text", async () => {
    const f = fakes()
    const fields = [{ name: "go", label: "Go", choices: ["yes", "no"], value: "no" }, { name: "title", label: "Title", value: "Fix login" }, { name: "note", label: "Note", value: 3 }]
    await ask(f.ports, { room: "#fl0", question: "Move it?", options: { kind: "form", fields } })
    const view = await formView(f.ports, "msg1")

    expect(view!.blocks.map(b => b.element)).toEqual([
      expect.objectContaining({ type: "static_select", initialValue: "no" }),
      expect.objectContaining({ type: "plain_text_input", initialValue: "Fix login" }),
      expect.not.objectContaining({ initialValue: expect.anything() }),
    ])
  })

  it("opens nothing for an answered or unknown question", async () => {
    const f = fakes()
    await ask(f.ports, { room: "#fl0", question: "Where?", options: FORM })
    await answer(f.ports, "msg1", { env: "dev", note: "" }, alex)
    expect(await formView(f.ports, "msg1")).toBeUndefined()
    expect(await formView(f.ports, "msg9")).toBeUndefined()
  })

  it("reads a submitted form's state into a record by field name", () => {
    expect(formValue(FORM, { env: { env: "prod" }, note: { note: "today" } })).toEqual({ env: "prod", note: "today" })
    expect(formValue(FORM, { env: { env: "prod" } })).toEqual({ env: "prod", note: "" })
  })

  it("reads a prefilled field the submitted state leaves out as its value, so an untouched form sends what it opened with", async () => {
    const f = fakes()
    const fields = [{ name: "go", label: "Go", choices: ["yes", "no"], value: "yes" }, { name: "title", label: "Title", value: "Fix login" }, { name: "note", label: "Note" }]
    await ask(f.ports, { room: "#fl0", question: "Move it?", options: { kind: "form", fields } })
    const { options } = (await f.ports.store.get("msg1"))!

    expect(formValue(options, {})).toEqual({ go: "yes", title: "Fix login", note: "" })
    expect(formValue(options, { title: { title: "" } })).toEqual({ go: "yes", title: "", note: "" })
  })
})

describe("answer", () => {
  it("posts a thread reply carrying the answer and swaps the buttons for the ✅ line", async () => {
    const f = fakes()
    await ask(f.ports, { room: "#fl0", question: "Ship it?", options: { kind: "choice", choices: ["Yes", "No"] } })
    await answer(f.ports, "msg1", "Yes", alex)

    const reply = f.messages[1]!
    expect(reply).toMatchObject({ roomId: "Room1", threadId: "msg1", text: "✅ Yes, answered by Alex Smith" })
    expect(readAnswerBlock(reply.blocks)).toEqual({ value: "Yes", by: "Alex Smith" })
    const question = f.messages[0]!
    expect(elements(question.blocks)).toEqual([])
    expect(JSON.stringify(question.blocks)).toContain("✅ Yes, answered by Alex Smith")
    expect(readAnswerBlock(question.blocks)).toBeUndefined()
  })

  it("lets only the first click answer", async () => {
    const f = fakes()
    await ask(f.ports, { room: "#fl0", question: "Ship it?", options: { kind: "choice", choices: ["Yes", "No"] } })
    await answer(f.ports, "msg1", "Yes", alex)
    await answer(f.ports, "msg1", "No", { id: "U2", username: "sam" })

    expect(f.messages).toHaveLength(2)
    expect(f.messages[1]!.text).toBe("✅ Yes, answered by Alex Smith")
  })

  it("ignores a choice the question doesn't offer, and a question it didn't ask", async () => {
    const f = fakes()
    await ask(f.ports, { room: "#fl0", question: "Ship it?", options: { kind: "choice", choices: ["Yes", "No"] } })
    await answer(f.ports, "msg1", "Maybe", alex)
    await answer(f.ports, "msg7", "Yes", alex)
    expect(f.messages).toHaveLength(1)
  })

  it("answers a form with a record, shown as k: v pairs, by username when there's no name", async () => {
    const f = fakes()
    await ask(f.ports, { room: "#fl0", question: "Where?", options: FORM })
    await answer(f.ports, "msg1", { env: "prod", note: "today" }, { id: "U2", username: "sam" })

    expect(f.messages[1]!.text).toBe("✅ env: prod, note: today, answered by sam")
    expect(readAnswerBlock(f.messages[1]!.blocks)).toEqual({ value: { env: "prod", note: "today" }, by: "sam" })
  })

  it("marks the answer block with a fixed id prefix the channel looks for", async () => {
    const f = fakes()
    await ask(f.ports, { room: "#fl0", question: "Ship it?", options: { kind: "choice", choices: ["Yes"] } })
    await answer(f.ports, "msg1", "Yes", alex)
    expect(f.messages[1]!.blocks.some(b => typeof b.blockId === "string" && b.blockId.startsWith(ANSWER_BLOCK))).toBe(true)
  })
})

describe("close", () => {
  it("replaces the buttons with the note, and a late click is ignored", async () => {
    const f = fakes()
    await ask(f.ports, { room: "#fl0", question: "Ship it?", options: { kind: "choice", choices: ["Yes", "No"] } })
    const res = await close(f.ports, { roomId: "Room1", msgId: "msg1", note: "Answered by a typed reply" })

    expect(res.status).toBe(200)
    expect(elements(f.messages[0]!.blocks)).toEqual([])
    expect(JSON.stringify(f.messages[0]!.blocks)).toContain("Answered by a typed reply")
    await answer(f.ports, "msg1", "Yes", alex)
    expect(f.messages).toHaveLength(1)
  })

  it("gives 400 for a bad body and 404 for a question in another room or never asked", async () => {
    const f = fakes()
    await ask(f.ports, { room: "#fl0", question: "Ship it?", options: { kind: "choice", choices: ["Yes"] } })
    expect((await close(f.ports, { msgId: "msg1" })).status).toBe(400)
    expect((await close(f.ports, { roomId: "Other", msgId: "msg1" })).status).toBe(404)
    expect((await close(f.ports, { roomId: "Room1", msgId: "msg9" })).status).toBe(404)
  })
})
