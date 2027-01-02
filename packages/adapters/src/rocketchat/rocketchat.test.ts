import { afterEach, describe, expect, it, vi } from "vitest"
import { RocketChatClient, RocketChatError, RoomRef, resolveRocketChatConfig } from "./client.ts"
import { FAKE_TOKEN, fakeRocketChat } from "./fake.test-helper.ts"
import { createRocketChat } from "./index.ts"

function setup(rc = fakeRocketChat()) {
  vi.useFakeTimers()
  const errors: unknown[] = []
  const adapter = createRocketChat({
    client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket),
    onError: (_, e) => void errors.push(e),
  })
  // Runs an op the way a store node does: string args through the input schema, the result through the output.
  // Each call is its own node visit unless a test passes the key of an earlier one.
  let visit = 0
  const run = async (name: string, args: Record<string, string>, key = `run1:node:${visit++}`): Promise<any> => {
    const op = adapter.ops[name]!
    return op.output.parse(await op.run(op.input.parse(args), { key, signal: new AbortController().signal }))
  }
  const sent = () => rc.calls.filter(c => c.method === "POST")
  const settle = () => vi.advanceTimersByTimeAsync(0)
  return { rc, adapter, run, sent, errors, settle }
}

// Starts watching and returns what fired, once the listener has subscribed.
async function watching(s: ReturnType<typeof setup>, config: Record<string, string>, trigger = "message.received") {
  const fired: any[] = []
  const stop = s.adapter.triggers[trigger]!.watch(config, p => void fired.push(p))
  await s.settle()
  return { fired, stop }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("sendMessage", () => {
  it("posts the text to the room and returns the message id", async () => {
    const s = setup()
    const { msgId } = await s.run("sendMessage", { room: "#fl0", text: "**hi**" })
    expect(s.sent()).toMatchObject([{ path: "/api/v1/chat.sendMessage", body: { message: { rid: s.rc.rooms.plain, msg: "**hi**" } } }])
    expect(msgId).toBe(s.rc.messages.at(-1)!._id)
  })

  it("shows pictures under the text, from a list given as JSON, and refuses one that isn't a list of urls", async () => {
    const s = setup()
    const url = "https://files.fake/a.png"
    await s.run("sendMessage", { room: "#fl0", text: "Pick one", images: JSON.stringify([{ name: "A", url }]) })
    expect(s.rc.messages.at(-1)).toMatchObject({ msg: "Pick one", attachments: [{ title: "A", title_link: url, image_url: url }] })

    await s.run("sendMessage", { room: "#fl0", text: "None", images: "[]" }, "none")
    expect(s.rc.messages.at(-1)).not.toHaveProperty("attachments")
    await expect(s.run("sendMessage", { room: "#fl0", text: "x", images: "A.png" }, "bad")).rejects.toThrow()
    await expect(s.run("sendMessage", { room: "#fl0", text: "x", images: '[{"name":"A","url":"A.png"}]' }, "worse")).rejects.toThrow()
  })

  it("takes a room id as it is, without looking it up", async () => {
    const s = setup()
    await s.run("sendMessage", { room: s.rc.rooms.other, text: "x" })
    expect(s.rc.calls.some(c => c.path === "/api/v1/rooms.info")).toBe(false)
    expect(s.rc.messages.at(-1)!.rid).toBe(s.rc.rooms.other)
  })

  it("fails clearly on a room name the server doesn't know", async () => {
    const s = setup()
    await expect(s.run("sendMessage", { room: "#nope", text: "x" })).rejects.toThrow(/rooms\.info returned 400 error-room-not-found/)
  })
})

describe("sending again with the same key", () => {
  it("sendMessage gives the message its key's id, and a retry returns that message without sending another", async () => {
    const s = setup()
    const first = await s.run("sendMessage", { room: "#fl0", text: "hi" }, "run1:note:0")
    const again = await s.run("sendMessage", { room: "#fl0", text: "hi" }, "run1:note:0")
    expect(again).toEqual(first)
    expect(s.sent()).toHaveLength(1)
    expect(s.rc.messages.filter(m => m.msg === "hi")).toHaveLength(1)
  })

  it("reply sent again with the same key returns the first reply", async () => {
    const s = setup()
    const orig = s.rc.postAs("ann", "!fl0 go")
    const first = await s.run("reply", { room: "#fl0", msgId: orig, text: "on it" }, "run1:reply:0")
    expect(await s.run("reply", { room: "#fl0", msgId: orig, text: "on it" }, "run1:reply:0")).toEqual(first)
    expect(s.sent()).toHaveLength(1)
  })

  it("a different key sends a new message", async () => {
    const s = setup()
    await s.run("sendMessage", { room: "#fl0", text: "hi" }, "run1:note:0")
    await s.run("sendMessage", { room: "#fl0", text: "hi" }, "run1:note:1")
    expect(s.sent()).toHaveLength(2)
  })
})

describe("reply and react", () => {
  it("reply starts a thread on the message it answers", async () => {
    const s = setup()
    const orig = s.rc.postAs("ann", "!fl0 go")
    const { msgId } = await s.run("reply", { room: s.rc.rooms.plain, msgId: orig, text: "done" })
    expect(s.sent()[0]!.body).toEqual({ message: { _id: expect.any(String), rid: s.rc.rooms.plain, msg: "done", tmid: orig } })
    expect(msgId).toBe(s.rc.messages.at(-1)!._id)
  })

  it("reply to a message already in a thread stays in that thread", async () => {
    const s = setup()
    const root = s.rc.postAs("ann", "!fl0 go")
    const first = (await s.run("reply", { room: "#fl0", msgId: root, text: "started" })).msgId
    await s.run("reply", { room: "#fl0", msgId: first, text: "finished" })
    expect(s.sent()[1]!.body).toEqual({ message: { _id: expect.any(String), rid: s.rc.rooms.plain, msg: "finished", tmid: root } })
  })

  it("reply to a message the room doesn't have fails clearly", async () => {
    const s = setup()
    const elsewhere = s.rc.postAs("ann", "hi", s.rc.rooms.other)
    await expect(s.run("reply", { room: s.rc.rooms.plain, msgId: "missing", text: "x" })).rejects.toThrow(`message missing is not in room ${s.rc.rooms.plain}`)
    await expect(s.run("reply", { room: s.rc.rooms.plain, msgId: elsewhere, text: "x" })).rejects.toThrow(`message ${elsewhere} is not in room ${s.rc.rooms.plain}`)
  })

  it("react adds the emoji, given with or without colons", async () => {
    const s = setup()
    const orig = s.rc.postAs("ann", "hi")
    expect(await s.run("react", { room: "#fl0", msgId: orig, emoji: "white_check_mark" })).toEqual({ msgId: orig })
    await s.run("react", { room: "#fl0", msgId: orig, emoji: ":tada:" })
    expect(s.sent().map(c => c.body)).toEqual([
      { messageId: orig, emoji: ":white_check_mark:", shouldReact: true },
      { messageId: orig, emoji: ":tada:", shouldReact: true },
    ])
  })

  // Rocket.Chat toggles a reaction unless told to add it, so a retried or looped Node must not take it off.
  it("react twice with the same emoji leaves the reaction on", async () => {
    const s = setup()
    const orig = s.rc.postAs("ann", "hi")
    await s.run("react", { room: "#fl0", msgId: orig, emoji: "white_check_mark" })
    await s.run("react", { room: "#fl0", msgId: orig, emoji: ":white_check_mark:" })
    expect(s.rc.messages.find(m => m._id === orig)!.reactions).toEqual({ ":white_check_mark:": { usernames: ["fl0"] } })
  })
})

describe("readMessage", () => {
  it("returns the sender's username and the body", async () => {
    const s = setup()
    const id = s.rc.postAs("ann", "hello")
    expect(await s.run("readMessage", { room: "#fl0", msgId: id })).toEqual({ sender: "ann", body: "hello", mine: false })
  })

  it("says when the bot sent the message", async () => {
    const s = setup()
    const { msgId } = await s.run("sendMessage", { room: "#fl0", text: "mine" })
    expect(await s.run("readMessage", { room: "#fl0", msgId })).toMatchObject({ sender: "fl0", mine: true })
  })

  it("returns the threadRoot of a message in a thread", async () => {
    const s = setup()
    const root = s.rc.postAs("ann", "root")
    const reply = s.rc.replyInThread("sam", root, "in thread")
    expect(await s.run("readMessage", { room: "#fl0", msgId: reply })).toEqual({ sender: "sam", body: "in thread", mine: false, threadRoot: root })
  })

  it("fails clearly on an unknown message id", async () => {
    const s = setup()
    await expect(s.run("readMessage", { room: "#fl0", msgId: "nope" })).rejects.toThrow(`message nope is not in room ${s.rc.rooms.plain}`)
  })
})

describe("rooms", () => {
  it("looks a room name up once", async () => {
    const s = setup()
    await s.run("sendMessage", { room: "#fl0", text: "a" })
    await s.run("sendMessage", { room: "#fl0", text: "b" })
    expect(s.rc.calls.filter(c => c.path === "/api/v1/rooms.info").map(c => c.query)).toEqual([{ roomName: "fl0" }])
  })

  it("accepts #names and room ids, and nothing else", () => {
    for (const ok of ["#fl0", "#team-chat.x_1", "GENERAL", "RoomPlain00000001"]) expect(RoomRef.safeParse(ok).success).toBe(true)
    for (const bad of ["", "#", "two words", "#a b", "!abc:server"]) expect(RoomRef.safeParse(bad).success).toBe(false)
  })

  it("the trigger reports a room it can't find through onError", async () => {
    const s = setup()
    const w = await watching(s, { room: "#nope" })
    w.stop()
    expect(s.errors.map(e => (e as Error).message)).toEqual([expect.stringMatching(/error-room-not-found/)])
  })
})

describe("message.received", () => {
  it("fires room, sender, body and msgId for someone else's new message", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" })
    const id = s.rc.postAs("ann", "hello")
    await s.settle()
    expect(w.fired).toEqual([{ room: s.rc.rooms.plain, sender: "ann", body: "hello", msgId: id }])
    w.stop()
  })

  it("ignores the bot's own messages, edits, system messages and other rooms", async () => {
    const s = setup()
    const w = await watching(s, { room: s.rc.rooms.plain })
    await s.run("sendMessage", { room: "#fl0", text: "from fl0" })
    s.rc.postAs("ann", "elsewhere", s.rc.rooms.other)
    s.rc.postAs("ann", "", s.rc.rooms.plain, { t: "uj" })
    const id = s.rc.postAs("ann", "before")
    await s.settle()
    s.rc.edit(id, "after")
    await s.settle()
    expect(w.fired.map(f => f.body)).toEqual(["before"])
    w.stop()
  })

  it("fires once for a message, though the server sends it again when its thread grows", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" })
    const root = s.rc.postAs("ann", "root")
    s.rc.replyInThread("sam", root, "reply")
    await s.settle()
    expect(w.fired.map(f => f.body)).toEqual(["root", "reply"])
    w.stop()
  })

  it("reads EJSON dates from the realtime API: fires on a new message stamped a few ms after ts, not on an older one updated", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" })
    const push = (_id: string, ts: number, updated: number) =>
      s.rc.sockets[0]!.push({
        msg: "changed",
        collection: "stream-room-messages",
        fields: { eventName: "__my_messages__", args: [{ _id, rid: s.rc.rooms.plain, msg: _id, u: { _id: "annId", username: "ann" }, ts: { $date: ts }, _updatedAt: { $date: ts + updated } }] },
      })
    push("fresh", 1_000_000, 12)
    push("old-root", 1_000_000, 60_000)
    await s.settle()
    expect(w.fired.map(f => f.msgId)).toEqual(["fresh"])
    w.stop()
  })

  it("a thread reply fires with threadRoot", async () => {
    const s = setup()
    const root = s.rc.postAs("ann", "root")
    const w = await watching(s, { room: "#fl0" })
    const id = s.rc.replyInThread("sam", root, "in thread")
    await s.settle()
    expect(w.fired).toEqual([{ room: s.rc.rooms.plain, sender: "sam", body: "in thread", msgId: id, threadRoot: root }])
    w.stop()
  })

  it("threadsOnly skips messages outside a thread, and 'false' lets them through", async () => {
    const s = setup()
    const root = s.rc.postAs("ann", "root")
    const only = await watching(s, { room: "#fl0", threadsOnly: "true" })
    const all = await watching(s, { room: "#fl0", threadsOnly: "false" })
    s.rc.postAs("ann", "outside")
    s.rc.replyInThread("ann", root, "inside")
    await s.settle()
    expect(only.fired.map(f => f.body)).toEqual(["inside"])
    expect(all.fired.map(f => f.body)).toEqual(["outside", "inside"])
    only.stop()
    all.stop()
  })

  it("mentionsOnly fires on a mention of the bot, by the server's list or @username in the text", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0", mentionsOnly: "true" })
    s.rc.postAs("ann", "hey @fl0 go", s.rc.rooms.plain, { mentions: [{ _id: s.rc.bot._id, username: "fl0" }] })
    s.rc.postAs("ann", "@fl0 typed")
    s.rc.postAs("ann", "@fl0x not me")
    s.rc.postAs("ann", "no mention")
    await s.settle()
    expect(w.fired.map(f => f.body)).toEqual(["hey @fl0 go", "@fl0 typed"])
    w.stop()
  })

  it("prefix fires on '!fl0 go' and a bare '!fl0', and skips 'hello !fl0' and '!fl0x'", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0", prefix: "!fl0" })
    for (const body of ["!fl0 go", "!fl0", "hello !fl0", "!fl0x"]) s.rc.postAs("ann", body)
    await s.settle()
    expect(w.fired.map(f => f.body)).toEqual(["!fl0 go", "!fl0"])
    w.stop()
  })

  it("triggers share one realtime connection, and it closes when the last one stops", async () => {
    const s = setup()
    const a = await watching(s, { room: "#fl0" })
    const b = await watching(s, { room: "#other" })
    expect(s.rc.sockets).toHaveLength(1)
    a.stop()
    expect(s.rc.openSockets()).toBe(1)
    b.stop()
    await s.settle()
    expect(s.rc.openSockets()).toBe(0)
    s.rc.postAs("ann", "late")
    await s.settle()
    expect(a.fired).toEqual([])
  })

  it("logs in over DDP with the token, subscribes to its messages, and answers ping with pong", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" })
    const socket = s.rc.sockets[0]!
    expect(socket.url).toBe("wss://chat.fake/websocket")
    expect(socket.sent.map(f => f.msg)).toEqual(["connect", "method", "sub"])
    expect(socket.sent[1]).toMatchObject({ method: "login", params: [{ resume: FAKE_TOKEN }] })
    expect(socket.sent[2]).toMatchObject({ name: "stream-room-messages", params: ["__my_messages__", false] })
    s.rc.ping()
    await s.settle()
    expect(socket.sent.at(-1)).toEqual({ msg: "pong" })
    w.stop()
  })

  it("reconnects after the socket drops, reporting the drop, and fires on messages after", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" })
    s.rc.drop()
    await s.settle()
    expect(s.errors.map(e => (e as Error).message)).toEqual(["rocketchat realtime connection closed"])
    await vi.advanceTimersByTimeAsync(1000)
    expect(s.rc.sockets).toHaveLength(2)
    expect(s.rc.openSockets()).toBe(1)

    const id = s.rc.postAs("ann", "after")
    await s.settle()
    expect(w.fired.map(f => f.msgId)).toEqual([id])
    w.stop()
  })

  it("backs off between failed reconnects", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" })
    s.rc.fail(401)
    s.rc.drop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(s.rc.sockets).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(s.rc.sockets).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(s.rc.sockets).toHaveLength(3)
    s.rc.fail(undefined)
    await vi.advanceTimersByTimeAsync(4000)
    expect(s.rc.openSockets()).toBe(1)
    const id = s.rc.postAs("ann", "back")
    await s.settle()
    expect(w.fired.map(f => f.msgId)).toEqual([id])
    w.stop()
  })

  it("stops firing once unwatched", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" })
    w.stop()
    s.rc.postAs("ann", "late")
    await s.settle()
    expect(w.fired).toEqual([])
  })
})

describe("message.edited", () => {
  it("fires once with the new text when someone edits a message, not for the original or a later reaction", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" }, "message.edited")
    const id = s.rc.postAs("ann", "!fl0 biuld")
    await s.settle()
    s.rc.edit(id, "!fl0 build")
    await s.settle()
    s.rc.reactAs("sam", id, ":+1:")
    s.rc.replyInThread("sam", id, "ok")
    await s.settle()
    expect(w.fired).toEqual([{ room: s.rc.rooms.plain, sender: "ann", body: "!fl0 build", msgId: id, editedAt: expect.any(String) }])
    w.stop()
  })

  it("fires for each edit, skips the bot's own and other rooms, and applies the same filters as message.received", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0", prefix: "!fl0" }, "message.edited")
    const id = s.rc.postAs("ann", "!fl0 one")
    const plain = s.rc.postAs("ann", "chat")
    const elsewhere = s.rc.postAs("ann", "!fl0 there", s.rc.rooms.other)
    const { msgId: mine } = await s.run("sendMessage", { room: "#fl0", text: "!fl0 from fl0" })
    s.rc.edit(id, "!fl0 two")
    s.rc.edit(id, "!fl0 three")
    s.rc.edit(plain, "still chat")
    s.rc.edit(elsewhere, "!fl0 still there")
    s.rc.edit(mine, "!fl0 edited by fl0")
    await s.settle()
    expect(w.fired.map(f => f.body)).toEqual(["!fl0 two", "!fl0 three"])
    w.stop()
  })

  it("doesn't fire for a message edited before the watch began, when it changes again", async () => {
    const s = setup()
    const id = s.rc.postAs("ann", "before")
    s.rc.edit(id, "edited before")
    const w = await watching(s, { room: "#fl0" }, "message.edited")
    s.rc.reactAs("sam", id, ":eyes:")
    await s.settle()
    expect(w.fired).toEqual([])
    w.stop()
  })
})

describe("reaction.added", () => {
  it("fires once for each new reaction, with who reacted and the message", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" }, "reaction.added")
    const id = s.rc.postAs("ann", "ship it?")
    await s.settle()
    s.rc.reactAs("sam", id, ":+1:")
    await s.settle()
    s.rc.reactAs("sam", id, ":+1:")
    s.rc.replyInThread("bob", id, "agreed")
    await s.settle()
    expect(w.fired).toEqual([{ room: s.rc.rooms.plain, sender: "sam", emoji: ":+1:", author: "ann", body: "ship it?", msgId: id }])
    w.stop()
  })

  it("doesn't fire for reactions already on a message when the watch began, nor fl0's own", async () => {
    const s = setup()
    const id = s.rc.postAs("ann", "old")
    s.rc.reactAs("sam", id, ":+1:")
    const w = await watching(s, { room: "#fl0" }, "reaction.added")
    s.rc.reactAs("bob", id, ":eyes:")
    await s.settle()
    s.rc.reactAs("kim", id, ":tada:")
    await s.run("react", { room: "#fl0", msgId: id, emoji: "rocket" })
    await s.settle()
    expect(w.fired.map(f => `${f.sender} ${f.emoji}`)).toEqual(["kim :tada:"])
    w.stop()
  })

  it("emoji picks one reaction, with or without colons, and mineOnly only reactions to fl0's messages", async () => {
    const s = setup()
    const one = await watching(s, { room: "#fl0", emoji: "white_check_mark" }, "reaction.added")
    const mine = await watching(s, { room: "#fl0", mineOnly: "true" }, "reaction.added")
    const theirs = s.rc.postAs("ann", "theirs")
    const { msgId: ours } = await s.run("sendMessage", { room: "#fl0", text: "approve?" })
    await s.settle()
    s.rc.reactAs("sam", theirs, ":white_check_mark:")
    s.rc.reactAs("sam", theirs, ":x:")
    s.rc.reactAs("sam", ours, ":x:")
    await s.settle()
    expect(one.fired.map(f => `${f.msgId} ${f.emoji}`)).toEqual([`${theirs} :white_check_mark:`])
    expect(mine.fired.map(f => `${f.msgId} ${f.emoji}`)).toEqual([`${ours} :x:`])
    one.stop()
    mine.stop()
  })
})

describe("secrets and config", () => {
  it.each([401, 500])("keeps the token and user id out of a %i error and what onError receives", async status => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" })
    s.rc.fail(status)
    s.rc.drop()
    await vi.advanceTimersByTimeAsync(1000)
    w.stop()
    const err = await s.run("sendMessage", { room: "#other", text: "x" }).catch(e => e)
    expect(s.errors.length).toBeGreaterThan(1)
    for (const e of [err, ...s.errors]) {
      expect(e).toBeInstanceOf(Error)
      const seen = `${(e as Error).message} ${(e as Error).stack} ${JSON.stringify(e)} ${String((e as Error).cause ?? "")}`
      expect(seen).not.toContain(FAKE_TOKEN)
      expect(seen).not.toContain(s.rc.userId)
    }
    expect((err as Error).message).toContain(String(status))
    expect((err as Error).message).toContain("error-unauthorized")
  })

  it("sends the token only in the auth headers and the login frame", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0" })
    await s.run("sendMessage", { room: "#fl0", text: "x" })
    w.stop()
    for (const c of s.rc.calls) {
      expect(JSON.stringify({ ...c, authToken: undefined })).not.toContain(FAKE_TOKEN)
      expect(c.authToken).toBe(FAKE_TOKEN)
      expect(c.userId).toBe(s.rc.userId)
    }
    const frames = s.rc.sockets.flatMap(sk => sk.sent)
    expect(frames.filter(f => JSON.stringify(f).includes(FAKE_TOKEN)).map(f => f.method)).toEqual(["login"])
  })

  it("keeps the token out of a network error, and drops its cause", async () => {
    const leaky = (async () => {
      throw new Error(`connect ECONNREFUSED with token ${FAKE_TOKEN}`, { cause: { headers: { "x-auth-token": FAKE_TOKEN } } })
    }) as typeof fetch
    const client = new RocketChatClient({ url: "https://chat.fake", userId: "u1", token: FAKE_TOKEN }, leaky)
    const err = await client.me().catch(e => e)

    expect(err).toBeInstanceOf(RocketChatError)
    expect(err.cause).toBeUndefined()
    expect(`${err.message} ${err.stack} ${JSON.stringify(err)}`).not.toContain(FAKE_TOKEN)
    expect(err.message).toContain("ECONNREFUSED")
  })

  it("the default onError logs a trigger's failure without the token", async () => {
    const rc = fakeRocketChat()
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const adapter = createRocketChat({ client: async () => new RocketChatClient({ url: rc.url, userId: rc.userId, token: rc.token }, rc.fetch, rc.socket) })
    rc.fail(401)
    vi.useFakeTimers()
    const stop = adapter.triggers["message.received"]!.watch({ room: "#fl0" }, () => {})
    await vi.advanceTimersByTimeAsync(0)
    stop()

    expect(logged).toHaveBeenCalled()
    expect(JSON.stringify(logged.mock.calls)).not.toContain(rc.token)
    logged.mockRestore()
  })

  it("connect() names the missing env vars, but createRocketChat() does not throw", async () => {
    vi.stubEnv("FL0_ROCKETCHAT_URL", "")
    vi.stubEnv("FL0_ROCKETCHAT_USER_ID", "")
    vi.stubEnv("FL0_ROCKETCHAT_TOKEN", "")
    const adapter = createRocketChat()
    await expect(adapter.connect()).rejects.toThrow(/FL0_ROCKETCHAT_URL, FL0_ROCKETCHAT_USER_ID and FL0_ROCKETCHAT_TOKEN/)
    vi.stubEnv("FL0_ROCKETCHAT_URL", "https://chat.example/")
    vi.stubEnv("FL0_ROCKETCHAT_USER_ID", "u1")
    expect(() => resolveRocketChatConfig(process.env)).toThrow(/needs FL0_ROCKETCHAT_TOKEN set/)
    vi.stubEnv("FL0_ROCKETCHAT_TOKEN", "t")
    expect(resolveRocketChatConfig(process.env)).toEqual({ url: "https://chat.example", userId: "u1", token: "t" })
  })

  it("connect() checks the token with me, and retries after a failure", async () => {
    const s = setup()
    s.rc.fail(401)
    await expect(s.adapter.connect()).rejects.toThrow(/returned 401/)
    s.rc.fail(undefined)
    await s.adapter.connect()
    expect(s.rc.calls.map(c => c.path)).toEqual(["/api/v1/me", "/api/v1/me"])
  })
})
