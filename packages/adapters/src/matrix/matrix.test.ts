import { afterEach, describe, expect, it, vi } from "vitest"
import { MatrixClient, MatrixError, resolveMatrixConfig } from "./client.ts"
import { FAKE_TOKEN, fakeHomeserver } from "./fake.test-helper.ts"
import { createMatrix } from "./index.ts"

const ENCRYPTED = "room !secret:fake.server is end-to-end encrypted; the matrix adapter only supports unencrypted rooms"

function setup() {
  const hs = fakeHomeserver()
  const errors: unknown[] = []
  const adapter = createMatrix({
    client: async () => new MatrixClient({ homeserver: hs.homeserver, token: hs.token }, hs.fetch),
    pollIntervalSec: 3600,
    onError: (_, e) => void errors.push(e),
  })
  // Runs an op the way a store node does: string args through the input schema, the result through the output.
  const run = async (name: string, args: Record<string, string>): Promise<any> => {
    const op = adapter.ops[name]!
    return op.output.parse(await op.run(op.input.parse(args)))
  }
  const sent = () => hs.calls.filter(c => c.method === "PUT")
  return { hs, adapter, run, sent, errors }
}

// Starts watching and returns what fired; each poll() runs one sync, as the timer would.
async function watching(s: ReturnType<typeof setup>, config: Record<string, string>) {
  vi.useFakeTimers()
  const fired: any[] = []
  const stop = s.adapter.triggers["message.received"]!.watch(config, p => void fired.push(p))
  const poll = async () => {
    await vi.advanceTimersByTimeAsync(3600 * 1000)
  }
  await vi.advanceTimersByTimeAsync(0)
  return { fired, stop, poll }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("sendMessage", () => {
  it("PUTs plain text as the body and rendered HTML as the formatted body, returning the event id", async () => {
    const s = setup()
    const { eventId } = await s.run("sendMessage", { room: s.hs.rooms.plain, markdown: "**hi**" })
    const [put] = s.sent()
    expect(put!.path).toMatch(/^\/rooms\/!plain:fake\.server\/send\/m\.room\.message\/.+/)
    expect(put!.body).toEqual({
      msgtype: "m.text",
      body: "hi",
      format: "org.matrix.custom.html",
      formatted_body: "<p><strong>hi</strong></p>",
    })
    expect(eventId).toBe(s.hs.timeline.at(-1)!.event_id)
  })

  it("gives clients without HTML readable plain text, with link targets kept", async () => {
    const s = setup()
    const markdown = "# Run done\n\n**Passed** in _2m_, see [the PR](https://example.org/pr/1) & `logs`.\n\n- one\n- two"
    await s.run("sendMessage", { room: s.hs.rooms.plain, markdown })
    expect((s.sent()[0]!.body as { body: string }).body).toBe(
      "Run done\n\nPassed in 2m, see the PR (https://example.org/pr/1) & logs.\n\n- one\n- two",
    )
  })

  it("escapes raw HTML in the Markdown instead of passing it through", async () => {
    const s = setup()
    await s.run("sendMessage", { room: s.hs.rooms.plain, markdown: "<script>x</script> <b>b</b>" })
    const html = (s.sent()[0]!.body as { formatted_body: string }).formatted_body
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("<b>")
  })

  it("uses a fresh transaction id for each message", async () => {
    const s = setup()
    await s.run("sendMessage", { room: s.hs.rooms.plain, markdown: "a" })
    await s.run("sendMessage", { room: s.hs.rooms.plain, markdown: "a" })
    const [a, b] = s.sent().map(c => c.path)
    expect(a).not.toBe(b)
  })
})

describe("reply and react", () => {
  it("reply starts a thread on the event it answers, with a rich-reply fallback", async () => {
    const s = setup()
    const orig = s.hs.postAs("@ann:fake.server", { body: "!fl0 go" })
    const { eventId } = await s.run("reply", { room: s.hs.rooms.plain, eventId: orig, markdown: "**done**" })
    expect(s.sent()[0]!.body).toMatchObject({
      body: "done",
      formatted_body: "<p><strong>done</strong></p>",
      "m.relates_to": { rel_type: "m.thread", event_id: orig, is_falling_back: true, "m.in_reply_to": { event_id: orig } },
    })
    expect(eventId).toBe(s.hs.timeline.at(-1)!.event_id)
  })

  it("reply to a message already in a thread stays in that thread", async () => {
    const s = setup()
    const root = s.hs.postAs("@ann:fake.server", { body: "!fl0 go" })
    const first = (await s.run("reply", { room: s.hs.rooms.plain, eventId: root, markdown: "started" })).eventId
    await s.run("reply", { room: s.hs.rooms.plain, eventId: first, markdown: "finished" })
    expect(s.sent()[1]!.body).toMatchObject({
      "m.relates_to": { rel_type: "m.thread", event_id: root, is_falling_back: true, "m.in_reply_to": { event_id: first } },
    })
  })

  it("reply to an event the room doesn't have fails clearly", async () => {
    const s = setup()
    await expect(s.run("reply", { room: s.hs.rooms.plain, eventId: "$missing", markdown: "x" })).rejects.toThrow(
      "event $missing is not in room !plain:fake.server",
    )
  })

  it("react sends an m.annotation with the key", async () => {
    const s = setup()
    const { eventId } = await s.run("react", { room: s.hs.rooms.plain, eventId: "$orig", key: "✅" })
    const [put] = s.sent()
    expect(put!.path).toMatch(/\/send\/m\.reaction\//)
    expect(put!.body).toEqual({ "m.relates_to": { rel_type: "m.annotation", event_id: "$orig", key: "✅" } })
    expect(eventId).toMatch(/^\$/)
  })
})

describe("readMessage", () => {
  it("returns the first message's sender and body", async () => {
    const s = setup()
    const root = s.hs.postAs("@ann:fake.server", { body: "FL0-93: which way?" })
    expect(await s.run("readMessage", { room: "#fl0:fake.server", eventId: root })).toStrictEqual({
      sender: "@ann:fake.server",
      body: "FL0-93: which way?",
      mine: false,
    })
  })

  it("says when the bot sent the message", async () => {
    const s = setup()
    const { eventId } = await s.run("sendMessage", { room: s.hs.rooms.plain, markdown: "**FL0-94** needs an answer" })
    expect(await s.run("readMessage", { room: s.hs.rooms.plain, eventId })).toMatchObject({ sender: s.hs.bot, body: "FL0-94 needs an answer", mine: true })
  })

  it("returns the threadRoot of a message in a thread", async () => {
    const s = setup()
    const root = s.hs.postAs("@ann:fake.server", { body: "root" })
    const answer = s.hs.postAs("@bob:fake.server", {
      body: "left",
      "m.relates_to": { rel_type: "m.thread", event_id: root, is_falling_back: true, "m.in_reply_to": { event_id: root } },
    })
    expect(await s.run("readMessage", { room: s.hs.rooms.plain, eventId: answer })).toStrictEqual({
      sender: "@bob:fake.server",
      body: "left",
      mine: false,
      threadRoot: root,
    })
  })

  it("fails clearly on an unknown event id", async () => {
    const s = setup()
    await expect(s.run("readMessage", { room: "#fl0:fake.server", eventId: "$nope" })).rejects.toThrow(
      "event $nope is not in room !plain:fake.server",
    )
  })

  it("fails clearly on an event that isn't a text message", async () => {
    const s = setup()
    const { eventId } = await s.run("react", { room: s.hs.rooms.plain, eventId: "$x", key: "👍" })
    await expect(s.run("readMessage", { room: s.hs.rooms.plain, eventId })).rejects.toThrow(
      `event ${eventId} in !plain:fake.server is not a text message`,
    )
  })

  it("refuses an encrypted room", async () => {
    const s = setup()
    await expect(s.run("readMessage", { room: s.hs.rooms.encrypted, eventId: "$x" })).rejects.toThrow(ENCRYPTED)
  })
})

describe("rooms", () => {
  it("resolves an alias through the directory once, and checks encryption once", async () => {
    const s = setup()
    await s.run("sendMessage", { room: "#fl0:fake.server", markdown: "a" })
    await s.run("react", { room: "#fl0:fake.server", eventId: "$x", key: "👍" })
    expect(s.hs.calls.filter(c => c.path.startsWith("/directory/room/"))).toHaveLength(1)
    expect(s.hs.calls.filter(c => c.path.includes("m.room.encryption"))).toHaveLength(1)
    expect(s.sent()[0]!.path).toContain("/rooms/!plain:fake.server/")
  })

  it.each(["sendMessage", "reply", "react"])("%s refuses an encrypted room", async op => {
    const s = setup()
    await expect(s.run(op, { room: s.hs.rooms.encrypted, eventId: "$x", key: "k", markdown: "m" })).rejects.toThrow(ENCRYPTED)
    expect(s.sent()).toEqual([])
  })

  it("accepts room ids with and without a server part, and aliases that name their server", () => {
    const { adapter } = setup()
    const op = adapter.ops.sendMessage!.input
    const config = adapter.triggers["message.received"]!.config
    for (const room of ["!KPDqFPNkNtTDmqIUiAUoz1gKCXSBedZHHDRUVvbXado", "!abc:example.org", "#fl0:matrix.example.org"]) {
      expect(op.safeParse({ room, markdown: "m" }).success).toBe(true)
      expect(config.safeParse({ room }).success).toBe(true)
    }
    for (const room of ["fl0", "#fl0", "!", "! spaced:x", "https://matrix.to/#/#fl0:example.org"]) {
      expect(op.safeParse({ room, markdown: "m" }).success).toBe(false)
    }
  })

  it("the trigger refuses an encrypted room through onError", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.encrypted })
    w.stop()
    expect((s.errors[0] as Error).message).toBe(ENCRYPTED)
  })
})

describe("message.received", () => {
  it("primes on the first sync: older messages, and ones before the first poll, never fire", async () => {
    const s = setup()
    s.hs.postAs("@ann:fake.server", { body: "old" })
    const w = await watching(s, { room: s.hs.rooms.plain })
    s.hs.postAs("@ann:fake.server", { body: "new" })
    await w.poll()
    w.stop()
    expect(w.fired.map(p => p.body)).toEqual(["new"])
  })

  it("fires room, sender, body and event id for a new message", async () => {
    const s = setup()
    const w = await watching(s, { room: "#fl0:fake.server" })
    const id = s.hs.postAs("@ann:fake.server", { body: "hello" })
    await w.poll()
    w.stop()
    expect(w.fired).toStrictEqual([{ room: s.hs.rooms.plain, sender: "@ann:fake.server", body: "hello", eventId: id }])
    expect(s.hs.calls.filter(c => c.path === "/sync").at(-1)!.query.since).toBeDefined()
  })

  it("ignores the bot's own messages, edits, and other rooms", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain })
    await s.run("sendMessage", { room: s.hs.rooms.plain, markdown: "from the bot" })
    s.hs.postAs("@ann:fake.server", { body: "elsewhere" }, s.hs.rooms.other)
    s.hs.postAs("@ann:fake.server", { body: "* edited", "m.relates_to": { rel_type: "m.replace", event_id: "$e1" } })
    s.hs.postAs("@ann:fake.server", { body: "kept" })
    await w.poll()
    w.stop()
    expect(w.fired.map(p => p.body)).toEqual(["kept"])
  })

  it("mentionsOnly fires on an m.mentions mention or the bot's id in the body, and skips the rest", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain, mentionsOnly: "true" })
    s.hs.postAs("@ann:fake.server", { body: "fl0 help", "m.mentions": { user_ids: [s.hs.bot] } })
    s.hs.postAs("@ann:fake.server", { body: `hey ${s.hs.bot} go` })
    s.hs.postAs("@ann:fake.server", { body: "just chatting" })
    s.hs.postAs("@ann:fake.server", { body: "someone else", "m.mentions": { user_ids: ["@bob:fake.server"] } })
    await w.poll()
    w.stop()
    expect(w.fired.map(p => p.body)).toEqual(["fl0 help", `hey ${s.hs.bot} go`])
  })

  it("mentionsOnly fires on a matrix.to pill in formatted_body, as clients without m.mentions send", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain, mentionsOnly: "true" })
    s.hs.postAs("@ann:fake.server", {
      body: "fl0: go",
      format: "org.matrix.custom.html",
      formatted_body: `<a href="https://matrix.to/#/${encodeURIComponent(s.hs.bot)}">fl0</a>: go`,
    })
    s.hs.postAs("@ann:fake.server", {
      body: "bob: go",
      format: "org.matrix.custom.html",
      formatted_body: `<a href="https://matrix.to/#/@bob:fake.server">bob</a>: go`,
    })
    s.hs.postAs("@ann:fake.server", { body: "fl0 again", formatted_body: `<a href="https://matrix.to/#/${s.hs.bot}">fl0</a> again` })
    await w.poll()
    w.stop()
    expect(w.fired.map(p => p.body)).toEqual(["fl0: go", "fl0 again"])
  })

  it("reports through onError when a sync was limited and older messages were skipped", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain })
    for (let i = 0; i < 3; i++) s.hs.postAs("@ann:fake.server", { body: `m${i}` })
    s.hs.timelineLimit = 2
    await w.poll()
    w.stop()
    expect(w.fired.map(p => p.body)).toEqual(["m1", "m2"])
    expect((s.errors[0] as Error).message).toMatch(/more messages arrived in !plain:fake\.server than one sync returns; some were skipped/)
  })

  it("mentionsOnly false lets every message through", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain, mentionsOnly: "false" })
    s.hs.postAs("@ann:fake.server", { body: "just chatting" })
    await w.poll()
    w.stop()
    expect(w.fired).toHaveLength(1)
  })

  it("prefix fires on '!fl0 go' and a bare '!fl0', and skips 'hello !fl0' and '!fl0x'", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain, prefix: "!fl0" })
    s.hs.postAs("@ann:fake.server", { body: "  !fl0 go" })
    s.hs.postAs("@ann:fake.server", { body: "hello !fl0" })
    s.hs.postAs("@ann:fake.server", { body: "!fl0x" })
    s.hs.postAs("@ann:fake.server", { body: "!fl0bar go" })
    s.hs.postAs("@ann:fake.server", { body: "!fl0" })
    s.hs.postAs("@ann:fake.server", { body: "!fl0\nrun it" })
    await w.poll()
    w.stop()
    expect(w.fired.map(p => p.body)).toEqual(["  !fl0 go", "!fl0", "!fl0\nrun it"])
  })

  it("a thread reply fires with threadRoot", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain })
    const root = s.hs.postAs("@fl0:fake.server", { body: "FL0-1: which way?" })
    s.hs.postAs("@ann:fake.server", {
      body: "left",
      "m.relates_to": { rel_type: "m.thread", event_id: root, is_falling_back: true, "m.in_reply_to": { event_id: root } },
    })
    await w.poll()
    w.stop()
    expect(w.fired.at(-1)).toMatchObject({ body: "left", threadRoot: root, replyTo: root })
  })

  it("a plain reply fires with replyTo and no threadRoot", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain })
    const x = s.hs.postAs("@bob:fake.server", { body: "question" })
    s.hs.postAs("@ann:fake.server", { body: "answer", "m.relates_to": { "m.in_reply_to": { event_id: x } } })
    await w.poll()
    w.stop()
    const reply = w.fired.at(-1)
    expect(reply).toMatchObject({ body: "answer", replyTo: x })
    expect(Object.keys(reply)).not.toContain("threadRoot")
  })

  it("threadsOnly skips messages outside a thread", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain, threadsOnly: "true" })
    const root = s.hs.postAs("@ann:fake.server", { body: "plain" })
    s.hs.postAs("@ann:fake.server", { body: "plain reply", "m.relates_to": { "m.in_reply_to": { event_id: root } } })
    s.hs.postAs("@ann:fake.server", { body: "in thread", "m.relates_to": { rel_type: "m.thread", event_id: root } })
    await w.poll()
    w.stop()
    expect(w.fired.map(p => p.body)).toEqual(["in thread"])
  })

  it("threadsOnly 'false' lets every message through", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain, threadsOnly: "false" })
    s.hs.postAs("@ann:fake.server", { body: "just chatting" })
    await w.poll()
    w.stop()
    expect(w.fired).toHaveLength(1)
  })

  it("threadsOnly still ignores the bot's own thread replies and edits in a thread", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain, threadsOnly: "true" })
    const root = s.hs.postAs("@ann:fake.server", { body: "root" })
    await s.run("reply", { room: s.hs.rooms.plain, eventId: root, markdown: "from the bot" })
    s.hs.postAs("@ann:fake.server", { body: "* edited", "m.relates_to": { rel_type: "m.replace", event_id: root } })
    s.hs.postAs("@ann:fake.server", { body: "kept", "m.relates_to": { rel_type: "m.thread", event_id: root } })
    await w.poll()
    w.stop()
    expect(w.fired.map(p => p.body)).toEqual(["kept"])
  })

  it("stops firing once unwatched", async () => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain })
    w.stop()
    s.hs.postAs("@ann:fake.server", { body: "late" })
    await w.poll()
    expect(w.fired).toEqual([])
    expect(s.hs.calls.filter(c => c.path === "/sync")).toHaveLength(1)
  })
})

describe("secrets and config", () => {
  it.each([401, 500])("keeps the token out of a %i error and what onError receives", async status => {
    const s = setup()
    const w = await watching(s, { room: s.hs.rooms.plain })
    s.hs.fail(status)
    await w.poll()
    w.stop()
    const err = await s.run("sendMessage", { room: "!new:fake.server", markdown: "x" }).catch(e => e)
    for (const e of [err, ...s.errors]) {
      expect(e).toBeInstanceOf(Error)
      const seen = `${(e as Error).message} ${(e as Error).stack} ${JSON.stringify(e)} ${String((e as Error).cause ?? "")}`
      expect(seen).not.toContain(s.hs.token)
      expect(seen).not.toMatch(/bearer/i)
    }
    expect((err as Error).message).toContain(String(status))
    expect((err as Error).message).toContain("M_UNKNOWN_TOKEN")
  })

  it("keeps the token out of a network error, and drops its cause", async () => {
    const leaky = (async () => {
      throw new Error(`connect ECONNREFUSED with Bearer ${FAKE_TOKEN}`, { cause: { headers: { authorization: `Bearer ${FAKE_TOKEN}` } } })
    }) as typeof fetch
    const client = new MatrixClient({ homeserver: "https://fake.server", token: FAKE_TOKEN }, leaky)
    const err = await client.whoami().catch(e => e)

    expect(err).toBeInstanceOf(MatrixError)
    expect(err.cause).toBeUndefined()
    expect(`${err.message} ${err.stack} ${JSON.stringify(err)}`).not.toContain(FAKE_TOKEN)
    expect(err.message).toContain("ECONNREFUSED")
  })

  it("the default onError logs a trigger's failure without the token", async () => {
    const hs = fakeHomeserver()
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const adapter = createMatrix({ client: async () => new MatrixClient({ homeserver: hs.homeserver, token: hs.token }, hs.fetch), pollIntervalSec: 3600 })
    hs.fail(401)
    vi.useFakeTimers()
    const stop = adapter.triggers["message.received"]!.watch({ room: hs.rooms.plain }, () => {})
    await vi.advanceTimersByTimeAsync(0)
    stop()

    expect(logged).toHaveBeenCalled()
    expect(JSON.stringify(logged.mock.calls)).not.toContain(hs.token)
    logged.mockRestore()
  })

  it("connect() names the missing env vars, but createMatrix() does not throw", async () => {
    vi.stubEnv("FL0_MATRIX_HOMESERVER", "")
    vi.stubEnv("FL0_MATRIX_TOKEN", "")
    const adapter = createMatrix()
    await expect(adapter.connect()).rejects.toThrow(/FL0_MATRIX_HOMESERVER.*FL0_MATRIX_TOKEN/)
    vi.stubEnv("FL0_MATRIX_HOMESERVER", "https://m.example")
    expect(() => resolveMatrixConfig()).toThrow(/FL0_MATRIX_TOKEN/)
  })

  it("connect() checks the token with whoami", async () => {
    const s = setup()
    await s.adapter.connect()
    expect(s.hs.calls.map(c => c.path)).toEqual(["/account/whoami"])
    expect(s.hs.calls[0]!.authorization).toBe(`Bearer ${s.hs.token}`)
  })
})
