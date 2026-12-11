import { afterEach, describe, expect, it, vi } from "vitest"
import type { HumanAnswer } from "@fl0/graph"
import { MatrixClient } from "./client.ts"
import { FAKE_TOKEN, fakeHomeserver } from "./fake.test-helper.ts"
import { createMatrix } from "./index.ts"

const ENCRYPTED = "room !secret:fake.server is end-to-end encrypted; the matrix adapter only supports unencrypted rooms"
const TICK = 10_000
const FORM = { kind: "form" as const, fields: [{ name: "env", label: "Environment", choices: ["dev", "prod"] }, { name: "note", label: "Note" }] }

function setup(hs = fakeHomeserver()) {
  vi.useFakeTimers()
  const errors: unknown[] = []
  const adapter = createMatrix({
    client: async () => new MatrixClient({ homeserver: hs.homeserver, token: hs.token }, hs.fetch),
    pollIntervalSec: TICK / 1000,
    onError: (_, e) => void errors.push(e),
  })
  const channel = adapter.channels!.matrix!
  const ask = (question = "Ship it?", room: string = hs.rooms.plain) =>
    channel.ask({ runId: "r1", nodeId: "ask", question, config: channel.config.parse({ room }) }) as Promise<{ room: string; eventId: string }>
  const answers: { ref: unknown; answer: HumanAnswer; by: string }[] = []
  const listen = async (refs: unknown[]) => {
    const stop = channel.listen(refs, (ref, answer, by) => void answers.push({ ref, answer, by }))
    // Lets the first sync prime before anyone replies.
    await vi.advanceTimersByTimeAsync(0)
    return stop
  }
  const tick = () => vi.advanceTimersByTimeAsync(TICK)
  const syncs = () => hs.calls.filter(c => c.path === "/sync").length
  return { hs, adapter, channel, ask, listen, answers, tick, syncs, errors }
}

afterEach(() => {
  vi.useRealTimers()
})

describe("matrix channel", () => {
  it("asks in the room, ending with how to answer, and returns the room and event id", async () => {
    const s = setup()
    const ref = await s.ask("Ship v2?", "#fl0:fake.server")

    expect(ref).toEqual({ room: s.hs.rooms.plain, eventId: expect.stringMatching(/^\$/) })
    const posted = s.hs.timeline.find(e => e.event_id === ref.eventId)!
    expect(posted).toMatchObject({ room: s.hs.rooms.plain, type: "m.room.message", sender: s.hs.bot })
    expect(posted.content).toMatchObject({ msgtype: "m.text", body: "Ship v2?\n\nReply in this thread to answer." })
    expect(JSON.parse(JSON.stringify(ref))).toEqual(ref)
  })

  it("lists the choices and a form's fields by name in the question", async () => {
    const s = setup()
    const choice = await s.channel.ask({ runId: "r1", nodeId: "ask", question: "Ship?", options: { kind: "choice", choices: ["yes", "no"] }, config: { room: s.hs.rooms.plain } }) as { eventId: string }
    const form = await s.channel.ask({ runId: "r1", nodeId: "ask", question: "Where?", options: FORM, config: { room: s.hs.rooms.plain } }) as { eventId: string }

    expect(s.hs.timeline.find(e => e.event_id === choice.eventId)!.content.body).toBe("Ship?\n\nReply with one of: yes, no\n\nReply in this thread to answer.")
    expect(s.hs.timeline.find(e => e.event_id === form.eventId)!.content.body).toBe(
      "Where?\n\nReply with one line per field, as name: value\n- env: Environment, one of: dev, prod\n- note: Note\n\nReply in this thread to answer.",
    )
  })

  it("takes a typed reply to a choice as the choice it names, or as typed", async () => {
    const s = setup()
    const ask = () => s.channel.ask({ runId: "r1", nodeId: "ask", question: "Ship?", options: { kind: "choice", choices: ["Yes", "No"] }, config: { room: s.hs.rooms.plain } }) as Promise<{ eventId: string }>
    const [one, two] = [await ask(), await ask()]
    const stop = await s.listen([one, two])

    s.hs.replyInThread("@alex:fake.server", one.eventId, "yes")
    s.hs.replyInThread("@alex:fake.server", two.eventId, "maybe")
    await s.tick()
    expect(s.answers.map(a => a.answer)).toEqual(["Yes", "maybe"])
    stop()
  })

  it("reads a form's reply into an object by field name", async () => {
    const s = setup()
    const ref = await s.channel.ask({ runId: "r1", nodeId: "ask", question: "Where?", options: FORM, config: { room: s.hs.rooms.plain } }) as { eventId: string }
    const stop = await s.listen([ref])

    s.hs.replyInThread("@alex:fake.server", ref.eventId, "env: prod\nnote: today")
    await s.tick()
    expect(s.answers.map(a => a.answer)).toEqual([{ env: "prod", note: "today" }])
    stop()
  })

  it("leaves a form open on a reply it can't read, saying in the thread what's wrong, and takes a later one", async () => {
    const s = setup()
    const ref = await s.channel.ask({ runId: "r1", nodeId: "ask", question: "Where?", options: FORM, config: { room: s.hs.rooms.plain } }) as { eventId: string }
    const stop = await s.listen([ref])
    const fromFl0 = () => s.hs.timeline.filter(e => e.sender === s.hs.bot && (e.content["m.relates_to"] as { event_id?: string } | undefined)?.event_id === ref.eventId).map(e => e.content.body)

    s.hs.replyInThread("@alex:fake.server", ref.eventId, "prod please")
    await s.tick()
    expect(s.answers).toEqual([])
    expect(fromFl0()).toEqual(["Couldn't read that: missing env, note. Reply with one line per field, as name: value."])

    s.hs.replyInThread("@alex:fake.server", ref.eventId, "env: dev\nnote: x")
    await s.tick()
    expect(s.answers.map(a => a.answer)).toEqual([{ env: "dev", note: "x" }])
    stop()
  })

  it("refuses to ask in an encrypted room", async () => {
    const s = setup()
    await expect(s.ask("Ship?", s.hs.rooms.encrypted)).rejects.toThrow(ENCRYPTED)
  })

  it("takes a thread reply as the answer, by the sender's display name", async () => {
    const s = setup()
    s.hs.setDisplayName("@alex:fake.server", "Alex")
    const ref = await s.ask()
    const stop = await s.listen([ref])

    s.hs.replyInThread("@alex:fake.server", ref.eventId, "yes")
    await s.tick()
    expect(s.answers).toEqual([{ ref, answer: "yes", by: "Alex" }])
    stop()
  })

  it("names a sender without a display name by their Matrix id", async () => {
    const s = setup()
    const ref = await s.ask()
    const stop = await s.listen([ref])

    s.hs.replyInThread("@sam:fake.server", ref.eventId, "no")
    await s.tick()
    expect(s.answers).toEqual([{ ref, answer: "no", by: "@sam:fake.server" }])
    stop()
  })

  it("ignores messages outside the thread, fl0's own replies and edits", async () => {
    const s = setup()
    const ref = await s.ask()
    const other = await s.ask("Other?")
    const stop = await s.listen([ref])

    s.hs.postAs("@alex:fake.server", { body: "yes, outside" })
    s.hs.replyInThread("@alex:fake.server", other.eventId, "yes, other thread")
    s.hs.replyInThread(s.hs.bot, ref.eventId, "fl0 talking")
    s.hs.postAs("@alex:fake.server", { body: "* edit", "m.relates_to": { rel_type: "m.replace", event_id: ref.eventId } })
    s.hs.replyInThread("@alex:fake.server", ref.eventId, "yes", s.hs.rooms.other)
    await s.tick()
    expect(s.answers).toEqual([])
    stop()
  })

  it("counts only the first reply in a thread", async () => {
    const s = setup()
    const ref = await s.ask()
    const stop = await s.listen([ref])

    s.hs.replyInThread("@alex:fake.server", ref.eventId, "first")
    s.hs.replyInThread("@sam:fake.server", ref.eventId, "second")
    await s.tick()
    s.hs.replyInThread("@sam:fake.server", ref.eventId, "third")
    await s.tick()
    expect(s.answers.map(a => a.answer)).toEqual(["first"])
    stop()
  })

  it("answers each open question from its own thread, with one sync per tick for all of them", async () => {
    const s = setup()
    const one = await s.ask("One?")
    const two = await s.ask("Two?")
    const stopOne = await s.listen([one])
    const stopTwo = await s.listen([two])
    const before = s.syncs()

    s.hs.replyInThread("@sam:fake.server", two.eventId, "for two")
    s.hs.replyInThread("@alex:fake.server", one.eventId, "for one")
    await s.tick()
    await s.tick()
    expect(s.syncs() - before).toBe(2)
    expect(s.answers).toHaveLength(2)
    expect(s.answers).toEqual(expect.arrayContaining([
      { ref: two, answer: "for two", by: "@sam:fake.server" },
      { ref: one, answer: "for one", by: "@alex:fake.server" },
    ]))

    stopOne()
    stopTwo()
    const stopped = s.syncs()
    await s.tick()
    expect(s.syncs()).toBe(stopped)
  })

  it("takes a reply sent before listening started, as after a restart, and only once", async () => {
    const before = setup()
    const ref = await before.ask()
    before.hs.replyInThread("@alex:fake.server", ref.eventId, "while fl0 was down")
    before.hs.replyInThread("@sam:fake.server", ref.eventId, "later")

    const after = setup(before.hs)
    const stop = await after.listen([ref])
    await after.tick()
    await after.tick()
    expect(after.answers).toEqual([{ ref, answer: "while fl0 was down", by: "@alex:fake.server" }])
    expect(after.hs.calls.some(c => c.path === `/rooms/${ref.room}/relations/${ref.eventId}/m.thread`)).toBe(true)
    stop()
  })

  it("rereads the thread when a busy room's sync skips older messages, so a reply among them still answers", async () => {
    const s = setup()
    const ref = await s.ask()
    const stop = await s.listen([ref])
    await s.tick()
    s.hs.timelineLimit = 2

    s.hs.replyInThread("@alex:fake.server", ref.eventId, "lost in the rush")
    for (let i = 0; i < 5; i++) s.hs.postAs("@sam:fake.server", { body: `chatter ${i}` })
    await s.tick()
    expect(s.answers).toEqual([{ ref, answer: "lost in the rush", by: "@alex:fake.server" }])
    stop()
  })

  it("tells a form reply it can't read that was sent while fl0 was down, once, across catch-ups and restarts", async () => {
    const before = setup()
    const ref = await before.channel.ask({ runId: "r1", nodeId: "ask", question: "Where?", options: FORM, config: { room: before.hs.rooms.plain } }) as { room: string; eventId: string }
    const fromFl0 = () => before.hs.timeline.filter(e => e.sender === before.hs.bot && (e.content["m.relates_to"] as { event_id?: string } | undefined)?.event_id === ref.eventId)
    before.hs.replyInThread("@alex:fake.server", ref.eventId, "prod please")

    const first = setup(before.hs)
    const stopFirst = await first.listen([ref])
    await first.tick()
    await first.tick()
    expect(fromFl0().map(e => e.content.body)).toEqual(["Couldn't read that: missing env, note. Reply with one line per field, as name: value."])

    first.hs.timelineLimit = 2
    for (let i = 0; i < 5; i++) first.hs.postAs("@sam:fake.server", { body: `chatter ${i}` })
    await first.tick()
    stopFirst()
    expect(fromFl0()).toHaveLength(1)

    const second = setup(before.hs)
    const stopSecond = await second.listen([ref])
    await second.tick()
    await second.tick()
    expect(fromFl0()).toHaveLength(1)
    expect(second.answers).toEqual([])
    stopSecond()
  })

  it("tells a form reply it can't read once when a limited sync both rereads the thread and carries the reply", async () => {
    const s = setup()
    const ref = await s.channel.ask({ runId: "r1", nodeId: "ask", question: "Where?", options: FORM, config: { room: s.hs.rooms.plain } }) as { eventId: string }
    const stop = await s.listen([ref])
    await s.tick()
    s.hs.timelineLimit = 2

    for (let i = 0; i < 5; i++) s.hs.postAs("@sam:fake.server", { body: `chatter ${i}` })
    s.hs.replyInThread("@alex:fake.server", ref.eventId, "prod please")
    await s.tick()
    expect(s.hs.timeline.filter(e => e.sender === s.hs.bot && (e.content["m.relates_to"] as { event_id?: string } | undefined)?.event_id === ref.eventId)).toHaveLength(1)
    stop()
  })

  it("tells a form reply it can't read even when fl0 posts elsewhere in the room later in the same sync", async () => {
    const s = setup()
    const a = await s.channel.ask({ runId: "r1", nodeId: "ask", question: "Where?", options: FORM, config: { room: s.hs.rooms.plain } }) as { eventId: string }
    const stop = await s.listen([a])
    await s.tick()

    s.hs.replyInThread("@alex:fake.server", a.eventId, "prod please")
    await s.ask("Another Run asking")
    await s.tick()
    expect(s.hs.timeline.filter(e => e.sender === s.hs.bot && (e.content["m.relates_to"] as { event_id?: string } | undefined)?.event_id === a.eventId)).toHaveLength(1)
    stop()
  })

  it("skips fl0's own replies when catching up on a thread", async () => {
    const s = setup()
    const ref = await s.ask()
    s.hs.replyInThread(s.hs.bot, ref.eventId, "fl0 talking")
    s.hs.replyInThread("@sam:fake.server", ref.eventId, "the answer")

    const stop = await s.listen([ref])
    await s.tick()
    expect(s.answers).toEqual([{ ref, answer: "the answer", by: "@sam:fake.server" }])
    stop()
  })

  it("shares one sync loop with message.received triggers at the same interval", async () => {
    const s = setup()
    const ref = await s.ask()
    const fired: unknown[] = []
    const unwatch = s.adapter.triggers["message.received"]!.watch({ room: s.hs.rooms.plain }, p => void fired.push(p))
    const stop = await s.listen([ref])
    const before = s.syncs()

    s.hs.replyInThread("@alex:fake.server", ref.eventId, "yes")
    await s.tick()
    expect(s.syncs() - before).toBe(1)
    expect(s.answers).toHaveLength(1)
    expect(fired).toHaveLength(1)
    unwatch()
    stop()
  })

  it("closes by replying in the question's thread with the note", async () => {
    const s = setup()
    const ref = await s.ask()

    await s.channel.close(ref, "No answer in time")
    const note = s.hs.timeline.at(-1)!
    expect(note).toMatchObject({ room: ref.room, sender: s.hs.bot })
    expect(note.content).toEqual({
      msgtype: "m.text",
      body: "No answer in time",
      "m.relates_to": { rel_type: "m.thread", event_id: ref.eventId, is_falling_back: true, "m.in_reply_to": { event_id: ref.eventId } },
    })
  })

  it("keeps the token out of errors and sends it only in the authorization header", async () => {
    const s = setup()
    const ref = await s.ask()
    const stop = await s.listen([ref])

    s.hs.fail(500)
    await s.tick()
    await expect(s.ask()).rejects.toThrow(/returned 500/)
    await expect(s.channel.close(ref, "x")).rejects.toThrow(/returned 500/)
    stop()

    expect(s.errors.length).toBeGreaterThan(0)
    for (const e of s.errors) expect(`${(e as Error).message} ${(e as Error).stack} ${JSON.stringify(e)}`).not.toContain(FAKE_TOKEN)
    for (const c of s.hs.calls) {
      expect(JSON.stringify({ ...c, authorization: undefined })).not.toContain(FAKE_TOKEN)
      expect(c.authorization).toBe(`Bearer ${FAKE_TOKEN}`)
    }
  })
})
