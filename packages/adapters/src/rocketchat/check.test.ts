import { describe, expect, it } from "vitest"
import { checkRocketChat } from "./check.ts"
import { resolveRocketChatAppConfig } from "./client.ts"
import { FAKE_APP_SECRET, FAKE_TOKEN, fakeRocketChat } from "./fake.test-helper.ts"
import { createRocketChat } from "./index.ts"

// The server, the bot's id and the room as fl0.yaml holds them; the token as .fl0/.env does.
function setup(settings: Record<string, unknown> = {}, env: Record<string, string> = { FL0_ROCKETCHAT_TOKEN: FAKE_TOKEN }) {
  const rc = fakeRocketChat()

  return { rc, options: { settings: { url: rc.url, userId: rc.userId, room: "#other", ...settings }, env, fetch: rc.fetch } }
}

const noSecrets = (result: unknown) => {
  expect(JSON.stringify(result)).not.toContain(FAKE_TOKEN)
  expect(JSON.stringify(result)).not.toContain(FAKE_APP_SECRET)
}

describe("checkRocketChat", () => {
  it("names the bot, the server and the room it can see", async () => {
    const { rc, options } = setup()
    const result = await checkRocketChat(options)

    expect(result).toEqual({ ok: true, message: `Acts on Rocket.Chat as ${rc.bot.username}, on https://chat.fake, in #other.` })
    expect(rc.calls.map(c => c.path)).toEqual(["/api/v1/me", "/api/v1/rooms.info"])
  })

  it("mentions the fl0 App when it is set", async () => {
    const { rc, options } = setup({ app: { url: "https://chat.fake/api/apps/private/a/h" } }, { FL0_ROCKETCHAT_TOKEN: FAKE_TOKEN, FL0_ROCKETCHAT_APP_SECRET: FAKE_APP_SECRET })
    const result = await checkRocketChat(options)

    expect(result).toMatchObject({ ok: true, message: expect.stringContaining("fl0 App") })
    expect(rc.appCalls).toEqual([])
    noSecrets(result)
  })

  it("says the token is missing and that it goes in .fl0/.env", async () => {
    const { rc, options } = setup({}, {})
    const result = await checkRocketChat(options)

    expect(result).toMatchObject({ ok: false, message: "rocketchat: missing token", fix: expect.stringContaining("Set FL0_ROCKETCHAT_TOKEN in .fl0/.env") })
    expect(rc.calls).toEqual([])
  })

  it("says half of the fl0 App is missing", async () => {
    const result = await checkRocketChat(setup({ app: { url: "https://chat.fake/api/apps/private/a/h" } }).options)

    expect(result).toMatchObject({ ok: false, message: "rocketchat: missing app.secret" })
  })

  it("says the login was refused, and how to fix it", async () => {
    const result = await checkRocketChat(setup({}, { FL0_ROCKETCHAT_TOKEN: "stale-token-value" }).options)

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("401"), fix: expect.stringContaining("personal access token") })
    expect(JSON.stringify(result)).not.toContain("stale-token-value")
  })

  it("keeps the token out when an error the client doesn't redact carries it", async () => {
    const { options } = setup()
    // A body that fails mid-read escapes RocketChatClient's own redaction, so only the check's hiding stands between it and a person.
    const fetch = (async () => ({ ok: false, status: 502, text: () => Promise.reject(new Error(`stream aborted for x-auth-token ${FAKE_TOKEN}`)) })) as unknown as typeof globalThis.fetch
    const result = await checkRocketChat({ ...options, fetch })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("stream aborted") })
    noSecrets(result)
  })

  it("says the room can't be seen, by #name or by id, asking the server either way", async () => {
    const byName = await checkRocketChat(setup({ room: "#nowhere" }).options)
    const byId = setup({ room: "NoSuchRoomId123" })
    const result = await checkRocketChat(byId.options)

    for (const r of [byName, result]) expect(r).toMatchObject({ ok: false, message: expect.stringContaining("error-room-not-found"), fix: expect.stringContaining("add fl0 to it") })
    expect(byId.rc.calls.find(c => c.path === "/api/v1/rooms.info")!.query).toEqual({ roomId: "NoSuchRoomId123" })
  })

  it("finds a room given by its id", async () => {
    const { rc, options } = setup({ room: fakeRocketChat().rooms.other })

    expect(await checkRocketChat(options)).toMatchObject({ ok: true, message: expect.stringContaining(`in ${rc.rooms.other}`) })
  })

  it("refuses a url carrying a username or password, without repeating them", async () => {
    const withPassword = "https://bot:hunter2pass@chat.example.com"
    const answers = [
      await checkRocketChat(setup({ url: withPassword }).options),
      await checkRocketChat(setup({}, { FL0_ROCKETCHAT_TOKEN: FAKE_TOKEN, FL0_ROCKETCHAT_URL: withPassword }).options),
      await checkRocketChat(setup({ app: { url: `${withPassword}/api/apps/private/a/h` } }, { FL0_ROCKETCHAT_TOKEN: FAKE_TOKEN, FL0_ROCKETCHAT_APP_SECRET: FAKE_APP_SECRET }).options),
    ]
    const { rc, options } = setup({}, { FL0_ROCKETCHAT_TOKEN: FAKE_TOKEN, FL0_ROCKETCHAT_URL: withPassword })
    const connectError = await createRocketChat(options).connect().then(() => "", (e: Error) => e.message)

    for (const result of answers) {
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("username or password") })
      expect(JSON.stringify(result)).not.toMatch(/hunter2pass|bot:/)
    }
    expect(connectError).toMatch(/username or password/)
    expect(connectError).not.toMatch(/hunter2pass|bot:/)
    expect(rc.calls).toEqual([])
  })

  it("refuses an App url carrying a username or password where the App is made, without repeating them", () => {
    const refuse = () => resolveRocketChatAppConfig({ FL0_ROCKETCHAT_APP_URL: "https://bot:hunter2pass@chat.example.com/api/apps/private/a/h", FL0_ROCKETCHAT_APP_SECRET: FAKE_APP_SECRET })
    const message = (() => { try { refuse() } catch (e) { return (e as Error).message } return "" })()

    expect(message).toMatch(/app\.url carries a username or password/)
    expect(message).not.toMatch(/hunter2pass|bot:/)
  })

  it("refuses a token written in fl0.yaml", async () => {
    const result = await checkRocketChat(setup({ token: FAKE_TOKEN }, {}).options)

    expect(result).toMatchObject({ ok: false, message: "rocketchat: token is a secret, written in fl0.yaml", fix: expect.stringContaining("FL0_ROCKETCHAT_TOKEN") })
    noSecrets(result)
  })

  it("is the adapter's own check, and the adapter logs in with the same settings", async () => {
    const { rc, options } = setup()
    const adapter = createRocketChat(options)

    expect(await adapter.check!()).toMatchObject({ ok: true })
    await adapter.connect()
    expect(rc.calls.filter(c => c.path === "/api/v1/me").every(c => c.authToken === FAKE_TOKEN && c.userId === rc.userId)).toBe(true)
  })
})
