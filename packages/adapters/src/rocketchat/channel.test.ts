import { afterEach, describe, expect, it, vi } from "vitest"
import type { HumanAnswer, HumanOptions } from "@fl0/graph"
import { RocketChatAppClient, RocketChatClient, resolveRocketChatAppConfig } from "./client.ts"
import { FAKE_APP_SECRET, FAKE_TOKEN, fakeRocketChat } from "./fake.test-helper.ts"
import { createRocketChat } from "./index.ts"

const FORM = { kind: "form" as const, fields: [{ name: "env", label: "Environment", choices: ["dev", "prod"] }, { name: "note", label: "Note" }] }

function setup(rc = fakeRocketChat(), withApp = false) {
  vi.useFakeTimers()
  const errors: unknown[] = []
  const adapter = createRocketChat({
    client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket),
    onError: (_, e) => void errors.push(e),
    app: async () => (withApp ? new RocketChatAppClient({ url: rc.appUrl, secret: FAKE_APP_SECRET }, rc.fetch) : undefined),
  })
  const channel = adapter.channels!.rocketchat!
  const ask = (question = "Ship it?", room: string = "#fl0") =>
    channel.ask({ runId: "r1", nodeId: "ask", question, config: channel.config.parse({ room }) }) as Promise<{ roomId: string; msgId: string }>
  const answers: { ref: unknown; answer: HumanAnswer; by: string }[] = []
  const settle = () => vi.advanceTimersByTimeAsync(0)
  const listen = async (refs: unknown[]) => {
    const stop = channel.listen(refs, (ref, answer, by) => void answers.push({ ref, answer, by }))
    await settle()
    return stop
  }
  const askWith = (question: string, options: HumanOptions) =>
    channel.ask({ runId: "r1", nodeId: "ask", question, options, config: channel.config.parse({ room: "#fl0" }) }) as Promise<{ roomId: string; msgId: string }>
  const threadReads = (msgId: string) => rc.calls.filter(c => c.path === "/api/v1/chat.getThreadMessages" && c.query.tmid === msgId).length
  return { rc, adapter, channel, ask, askWith, listen, answers, settle, errors, threadReads }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("rocketchat channel", () => {
  it("asks in the room, ending with how to answer, and returns the room and message id", async () => {
    const s = setup()
    const ref = await s.ask("Ship v2?")

    expect(ref).toEqual({ roomId: s.rc.rooms.plain, msgId: s.rc.messages.at(-1)!._id })
    expect(s.rc.messages.at(-1)).toMatchObject({ rid: s.rc.rooms.plain, msg: "Ship v2?\n\nReply in this thread to answer.", u: { _id: s.rc.bot._id } })
    expect(JSON.parse(JSON.stringify(ref))).toEqual(ref)
  })

  it("lists the choices and a form's fields by name in the question, and keeps them on the reference", async () => {
    const s = setup()
    const choice = await s.askWith("Ship?", { kind: "choice", choices: ["yes", "no"] })
    expect(s.rc.messages.at(-1)!.msg).toBe("Ship?\n\nReply with one of: yes, no\n\nReply in this thread to answer.")
    expect(choice).toMatchObject({ options: { kind: "choice", choices: ["yes", "no"] } })

    await s.askWith("Where?", FORM)
    expect(s.rc.messages.at(-1)!.msg).toBe(
      "Where?\n\nReply with one line per field, as name: value\n- env: Environment, one of: dev, prod\n- note: Note\n\nReply in this thread to answer.",
    )
  })

  it("takes a typed reply to a choice as the choice it names, or as typed", async () => {
    const s = setup()
    const one = await s.askWith("Ship?", { kind: "choice", choices: ["Yes", "No"] })
    const two = await s.askWith("Ship?", { kind: "choice", choices: ["Yes", "No"] })
    const stop = await s.listen([one, two])

    s.rc.replyInThread("alex", one.msgId, "yes")
    s.rc.replyInThread("alex", two.msgId, "maybe")
    await s.settle()
    expect(s.answers.map(a => a.answer)).toEqual(["Yes", "maybe"])
    stop()
  })

  it("reads a form's reply into an object by field name", async () => {
    const s = setup()
    const ref = await s.askWith("Where?", FORM)
    const stop = await s.listen([ref])

    s.rc.replyInThread("alex", ref.msgId, "env: prod\nnote: today")
    await s.settle()
    expect(s.answers.map(a => a.answer)).toEqual([{ env: "prod", note: "today" }])
    stop()
  })

  it("shows a form's prefilled values in the question, and a reply of ok keeps them", async () => {
    const s = setup()
    const ref = await s.askWith("Move it?", { kind: "form", fields: [{ name: "go", label: "Go", choices: ["yes", "no"], value: "yes" }, { name: "title", label: "Title", value: "Fix login" }] })
    expect(s.rc.messages.at(-1)!.msg).toBe(
      "Move it?\n\nReply with one line per field, as name: value\n- go: Go, one of: yes, no (now: yes)\n- title: Title (now: Fix login)\nReply `ok` to keep these, or send only the fields you change.\n\nReply in this thread to answer.",
    )
    const stop = await s.listen([ref])

    s.rc.replyInThread("alex", ref.msgId, "ok")
    await s.settle()
    expect(s.answers.map(a => a.answer)).toEqual([{ go: "yes", title: "Fix login" }])
    stop()
  })

  it("leaves a form open on a reply it can't read, saying so in the thread, and takes a later one", async () => {
    const s = setup()
    const ref = await s.askWith("Where?", FORM)
    const stop = await s.listen([ref])
    const fromFl0 = () => s.rc.messages.filter(m => m.u._id === s.rc.bot._id && m.tmid === ref.msgId).map(m => m.msg)

    s.rc.replyInThread("alex", ref.msgId, "prod please")
    await s.settle()
    expect(s.answers).toEqual([])
    expect(fromFl0()).toEqual(["Couldn't read that: missing env, note. Reply with one line per field, as name: value."])

    s.rc.replyInThread("alex", ref.msgId, "env: dev\nnote: x")
    await s.settle()
    expect(s.answers.map(a => a.answer)).toEqual([{ env: "dev", note: "x" }])
    stop()
  })

  it("doesn't repeat what's wrong with an unreadable reply that catch-up meets again", async () => {
    const s = setup()
    const ref = await s.askWith("Where?", FORM)
    s.rc.replyInThread("alex", ref.msgId, "prod please")
    const stop = await s.listen([ref])

    expect(s.answers).toEqual([])
    expect(s.rc.messages.filter(m => m.u._id === s.rc.bot._id && m.tmid === ref.msgId)).toEqual([])
    stop()
  })

  it("takes a thread reply as the answer, by the sender's name", async () => {
    const s = setup()
    s.rc.setName("alexId", "Alex")
    const ref = await s.ask()
    const stop = await s.listen([ref])

    s.rc.replyInThread("alexId", ref.msgId, "yes")
    await s.settle()
    expect(s.answers).toEqual([{ ref, answer: "yes", by: "Alex" }])
    stop()
  })

  it("names a sender without a name by their username", async () => {
    const s = setup()
    s.rc.setUsername("samId", "sam")
    const ref = await s.ask()
    const stop = await s.listen([ref])

    s.rc.replyInThread("samId", ref.msgId, "no")
    await s.settle()
    expect(s.answers).toEqual([{ ref, answer: "no", by: "sam" }])
    stop()
  })

  it("ignores messages outside the thread, other threads, fl0's own replies, edits and other rooms", async () => {
    const s = setup()
    const ref = await s.ask()
    const other = await s.ask("Other?")
    const stop = await s.listen([ref])

    s.rc.postAs("alex", "yes, outside")
    s.rc.replyInThread("alex", other.msgId, "yes, other thread")
    s.rc.replyInThread(s.rc.bot._id, ref.msgId, "fl0 talking")
    s.rc.replyInThread("alex", ref.msgId, "yes", s.rc.rooms.other)
    s.rc.postAs("alex", "an edit", s.rc.rooms.plain, { tmid: ref.msgId, editedAt: "2026-01-01T00:00:00Z" })
    await s.settle()
    expect(s.answers).toEqual([])
    stop()
  })

  it("counts only the first reply in a thread", async () => {
    const s = setup()
    const ref = await s.ask()
    const stop = await s.listen([ref])

    s.rc.replyInThread("alex", ref.msgId, "first")
    s.rc.replyInThread("sam", ref.msgId, "second")
    await s.settle()
    s.rc.replyInThread("sam", ref.msgId, "third")
    await s.settle()
    expect(s.answers.map(a => a.answer)).toEqual(["first"])
    stop()
  })

  it("answers each open question from its own thread, over one shared connection", async () => {
    const s = setup()
    const one = await s.ask("One?")
    const two = await s.ask("Two?")
    const stopOne = await s.listen([one])
    const stopTwo = await s.listen([two])
    expect(s.rc.sockets).toHaveLength(1)

    s.rc.replyInThread("sam", two.msgId, "for two")
    s.rc.replyInThread("alex", one.msgId, "for one")
    await s.settle()
    expect(s.answers).toEqual([
      { ref: two, answer: "for two", by: "sam" },
      { ref: one, answer: "for one", by: "alex" },
    ])
    stopOne()
    stopTwo()
  })

  it("takes a reply sent before listening started, as after a restart, and only once", async () => {
    const before = setup()
    const ref = await before.ask()
    before.rc.replyInThread(before.rc.bot._id, ref.msgId, "fl0 talking")
    before.rc.replyInThread("alex", ref.msgId, "while fl0 was down")
    before.rc.replyInThread("sam", ref.msgId, "later")

    const after = setup(before.rc)
    const stop = await after.listen([ref])
    await after.settle()
    expect(after.answers).toEqual([{ ref, answer: "while fl0 was down", by: "alex" }])
    expect(after.threadReads(ref.msgId)).toBe(1)
    stop()
  })

  it("reads a long thread a page at a time when catching up", async () => {
    const s = setup()
    const ref = await s.ask()
    for (let i = 0; i < 60; i++) s.rc.replyInThread(s.rc.bot._id, ref.msgId, `fl0 ${i}`)
    s.rc.replyInThread("alex", ref.msgId, "deep down")

    const stop = await s.listen([ref])
    expect(s.answers.map(a => a.answer)).toEqual(["deep down"])
    expect(s.rc.calls.filter(c => c.path === "/api/v1/chat.getThreadMessages").map(c => c.query.offset)).toEqual(["0", "50"])
    stop()
  })

  it("catches up after a reconnect on a reply sent while the socket was down", async () => {
    const s = setup()
    const ref = await s.ask()
    const stop = await s.listen([ref])
    expect(s.threadReads(ref.msgId)).toBe(1)

    s.rc.drop()
    await s.settle()
    s.rc.replyInThread("alex", ref.msgId, "while down")
    await s.settle()
    expect(s.answers).toEqual([])

    await vi.advanceTimersByTimeAsync(1000)
    expect(s.threadReads(ref.msgId)).toBe(2)
    expect(s.answers).toEqual([{ ref, answer: "while down", by: "alex" }])
    stop()
  })

  it("retries a failed catch-up on the next message", async () => {
    const s = setup()
    const ref = await s.ask()
    s.rc.replyInThread("alex", ref.msgId, "early")
    const getThread = s.rc.fetch
    let failing = true
    const flaky = (async (input: string | URL | Request, init?: RequestInit) =>
      failing && String(input).includes("getThreadMessages") ? new Response("{}", { status: 500 }) : getThread(input, init)) as typeof fetch
    const errors: unknown[] = []
    const adapter = createRocketChat({
      client: async () => new RocketChatClient({ url: s.rc.url, userId: s.rc.userId, token: s.rc.token }, flaky, s.rc.socket),
      onError: (_, e) => void errors.push(e),
    })
    const answers: HumanAnswer[] = []
    const stop = adapter.channels!.rocketchat!.listen([ref], (_, answer) => void answers.push(answer))
    await s.settle()
    expect(answers).toEqual([])
    expect(errors.map(e => (e as Error).message)).toEqual([expect.stringMatching(/getThreadMessages returned 500/)])

    failing = false
    s.rc.postAs("sam", "unrelated")
    await s.settle()
    expect(answers).toEqual(["early"])
    stop()
  })

  it("closes by posting the note in the question's thread", async () => {
    const s = setup()
    const ref = await s.ask()

    await s.channel.close(ref, "No answer in time")
    expect(s.rc.messages.at(-1)).toMatchObject({ rid: ref.roomId, tmid: ref.msgId, msg: "No answer in time", u: { _id: s.rc.bot._id } })
  })

  it("closes the connection once nobody listens", async () => {
    const s = setup()
    const ref = await s.ask()
    const stop = await s.listen([ref])
    expect(s.rc.openSockets()).toBe(1)

    stop()
    await s.settle()
    expect(s.rc.openSockets()).toBe(0)
    s.rc.drop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(s.rc.sockets).toHaveLength(1)
  })

  it("keeps the token out of errors", async () => {
    const s = setup()
    const ref = await s.ask()
    const stop = await s.listen([ref])

    s.rc.fail(500)
    s.rc.drop()
    await vi.advanceTimersByTimeAsync(1000)
    await expect(s.ask()).rejects.toThrow(/returned 500/)
    await expect(s.channel.close(ref, "x")).rejects.toThrow(/returned 500/)
    stop()

    expect(s.errors.length).toBeGreaterThan(0)
    for (const e of s.errors) expect(`${(e as Error).message} ${(e as Error).stack} ${JSON.stringify(e)}`).not.toContain(FAKE_TOKEN)
  })
})

describe("rocketchat channel with the fl0 App", () => {
  const CHOICE = { kind: "choice" as const, choices: ["Yes", "No"] }
  const appSetup = () => setup(fakeRocketChat(), true)

  it("asks through the App's /ask with the secret when there are options, and marks the reference", async () => {
    const s = appSetup()
    const ref = await s.askWith("Ship it?", CHOICE)

    expect(s.rc.appCalls).toEqual([{ path: "/ask", secret: FAKE_APP_SECRET, body: { room: "#fl0", question: "Ship it?", options: CHOICE } }])
    expect(ref).toEqual({ roomId: s.rc.rooms.plain, msgId: s.rc.messages.at(-1)!._id, options: CHOICE, app: true })
    expect(s.rc.calls.some(c => c.path === "/api/v1/chat.sendMessage")).toBe(false)
  })

  it("posts plain text without options, or without the App", async () => {
    const s = appSetup()
    expect(await s.ask("Ship it?")).not.toHaveProperty("app")
    const t = setup()
    expect(await t.askWith("Ship it?", CHOICE)).not.toHaveProperty("app")
    expect(s.rc.appCalls).toEqual([])
    expect(t.rc.messages.at(-1)!.msg).toContain("Reply with one of: Yes, No")
  })

  it("reads the App's settings from the environment, both or neither", () => {
    expect(resolveRocketChatAppConfig({})).toBeUndefined()
    expect(resolveRocketChatAppConfig({ FL0_ROCKETCHAT_APP_URL: "https://chat/api/apps/private/a/h/", FL0_ROCKETCHAT_APP_SECRET: "x" })).toEqual({ url: "https://chat/api/apps/private/a/h", secret: "x" })
    expect(() => resolveRocketChatAppConfig({ FL0_ROCKETCHAT_APP_URL: "https://chat" })).toThrow(/FL0_ROCKETCHAT_APP_SECRET/)
    expect(() => resolveRocketChatAppConfig({ FL0_ROCKETCHAT_APP_SECRET: "x" })).toThrow(/FL0_ROCKETCHAT_APP_URL/)
  })

  it("fails the ask on an App error, without the secret in it", async () => {
    const s = appSetup()
    s.rc.appFail(500)
    const error = await s.askWith("Ship it?", CHOICE).catch(e => e as Error)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toMatch(/500/)
    expect((error as Error).message).not.toContain(FAKE_APP_SECRET)
  })

  it("answers from the App's reply in the thread, by the name it carries, live and on catch-up", async () => {
    const s = appSetup()
    const live = await s.askWith("Ship it?", CHOICE)
    const early = await s.askWith("Where?", FORM)
    s.rc.appAnswer(early.msgId, { env: "prod", note: "" }, "Sam")
    const stop = await s.listen([live, early])

    s.rc.appAnswer(live.msgId, "Yes", "Alex Smith")
    await s.settle()
    expect(s.answers).toEqual([
      { ref: early, answer: { env: "prod", note: "" }, by: "Sam" },
      { ref: live, answer: "Yes", by: "Alex Smith" },
    ])
    stop()
  })

  it("ignores fl0's own replies without an answer, or with a malformed one", async () => {
    const s = appSetup()
    const ref = await s.askWith("Ship it?", CHOICE)
    const stop = await s.listen([ref])

    s.rc.replyInThread(s.rc.bot._id, ref.msgId, "✅ Yes, answered by Alex")
    s.rc.appAnswer(ref.msgId, 42, "Alex")
    s.rc.appAnswer(ref.msgId, { env: 1 }, "Alex")
    await s.settle()
    expect(s.answers).toEqual([])
    stop()
  })

  it("still takes a typed reply to an App question, and only the first of a typed reply and a click", async () => {
    const s = appSetup()
    const ref = await s.askWith("Ship it?", CHOICE)
    const stop = await s.listen([ref])

    s.rc.replyInThread("alex", ref.msgId, "no")
    s.rc.appAnswer(ref.msgId, "Yes", "Sam")
    await s.settle()
    expect(s.answers.map(a => [a.answer, a.by])).toEqual([["No", "alex"]])
    stop()
  })

  it("takes the buttons away through /close when a typed reply answers, and still answers if that fails", async () => {
    const s = appSetup()
    s.rc.setName("alexId", "Alex")
    const ref = await s.askWith("Ship it?", CHOICE)
    const form = await s.askWith("Where?", FORM)
    const stop = await s.listen([ref, form])

    s.rc.replyInThread("alexId", ref.msgId, "no")
    await s.settle()
    expect(s.rc.appCalls.at(-1)).toEqual({ path: "/close", secret: FAKE_APP_SECRET, body: { roomId: ref.roomId, msgId: ref.msgId, note: "✅ No, answered by Alex" } })

    s.rc.appFail(500)
    s.rc.replyInThread("alexId", form.msgId, "env: dev\nnote: x")
    await s.settle()
    expect(s.rc.appCalls.at(-1)).toMatchObject({ path: "/close", body: { note: "✅ env: dev, note: x, answered by Alex" } })
    expect(s.answers.map(a => a.answer)).toEqual(["No", { env: "dev", note: "x" }])
    expect(s.errors).toHaveLength(1)
    stop()
  })

  it("doesn't call /close after a typed reply to a question asked without the App", async () => {
    const s = appSetup()
    const ref = await s.ask()
    const stop = await s.listen([ref])
    s.rc.replyInThread("alex", ref.msgId, "yes")
    await s.settle()
    expect(s.rc.appCalls).toEqual([])
    stop()
  })

  it("takes a click over a later typed reply", async () => {
    const s = appSetup()
    const ref = await s.askWith("Ship it?", CHOICE)
    const stop = await s.listen([ref])

    s.rc.appAnswer(ref.msgId, "Yes", "Sam")
    s.rc.replyInThread("alex", ref.msgId, "no")
    await s.settle()
    expect(s.answers.map(a => [a.answer, a.by])).toEqual([["Yes", "Sam"]])
    stop()
  })

  it("closes through the App's /close, and still posts the note when that fails", async () => {
    const s = appSetup()
    const ref = await s.askWith("Ship it?", CHOICE)
    await s.channel.close!(ref, "Answered: Yes")
    expect(s.rc.appCalls.at(-1)).toEqual({ path: "/close", secret: FAKE_APP_SECRET, body: { roomId: ref.roomId, msgId: ref.msgId, note: "Answered: Yes" } })
    expect(s.rc.messages.at(-1)).toMatchObject({ tmid: ref.msgId, msg: "Answered: Yes" })

    const other = await s.askWith("Ship it?", CHOICE)
    s.rc.appFail(500)
    await s.channel.close!(other, "Timed out")
    expect(s.rc.messages.at(-1)).toMatchObject({ tmid: other.msgId, msg: "Timed out" })
    expect(s.errors).toHaveLength(1)
  })

  it("closes an old reference without the App flag by the note alone", async () => {
    const s = appSetup()
    const ref = await s.ask()
    await s.channel.close!(ref, "Done")
    expect(s.rc.appCalls).toEqual([])
  })
})
