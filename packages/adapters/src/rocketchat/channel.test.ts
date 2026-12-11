import { afterEach, describe, expect, it, vi } from "vitest"
import type { HumanAnswer } from "@fl0/graph"
import { RocketChatClient } from "./client.ts"
import { FAKE_TOKEN, fakeRocketChat } from "./fake.test-helper.ts"
import { createRocketChat } from "./index.ts"

function setup(rc = fakeRocketChat()) {
  vi.useFakeTimers()
  const errors: unknown[] = []
  const adapter = createRocketChat({
    client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket),
    onError: (_, e) => void errors.push(e),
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
  const threadReads = (msgId: string) => rc.calls.filter(c => c.path === "/api/v1/chat.getThreadMessages" && c.query.tmid === msgId).length
  return { rc, adapter, channel, ask, listen, answers, settle, errors, threadReads }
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
