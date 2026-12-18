import { join } from "node:path"
import { tmpdir } from "node:os"
import { describe, expect, it } from "vitest"
import { checkItsaplan } from "./check.ts"
import type { PlanClient, PlanConfig } from "./client.ts"
import { createItsaplan } from "./index.ts"

const URL = "https://plan.example.com/mcp"
const TOKEN = "itsaplan-secret-token-1234"
const nowhere = join(tmpdir(), "fl0-no-such-claude.json")

// An itsaplan MCP server that knows one key, and refuses any other the way a real one would, naming it.
function fakeServer() {
  const seen: PlanConfig[] = []
  const connectClient = async (config: PlanConfig): Promise<PlanClient> => {
    seen.push(config)
    const bearer = config.headers.Authorization
    if (bearer !== `Bearer ${TOKEN}`) throw new Error(`Error POSTing to endpoint (HTTP 401): invalid api key ${bearer ?? "(none)"}`)

    return { call: async tool => (tool === "get_current_user" ? { id: "u-1", username: "build-bot", name: "Build Bot" } : undefined) }
  }

  return { seen, connectClient }
}

describe("checkItsaplan", () => {
  it("names the user the key belongs to and the server", async () => {
    const server = fakeServer()
    const result = await checkItsaplan({ settings: { url: URL }, env: { FL0_ITSAPLAN_TOKEN: TOKEN }, connectClient: server.connectClient })

    expect(result).toEqual({ ok: true, message: "Acts on itsaplan as build-bot, on https://plan.example.com/mcp." })
    expect(server.seen).toEqual([{ url: URL, headers: { Authorization: `Bearer ${TOKEN}` } }])
  })

  it("takes the environment's url over the settings'", async () => {
    const server = fakeServer()
    await checkItsaplan({ settings: { url: URL }, env: { FL0_ITSAPLAN_URL: "https://plan2.example.com/mcp", FL0_ITSAPLAN_TOKEN: TOKEN }, connectClient: server.connectClient })

    expect(server.seen[0]!.url).toBe("https://plan2.example.com/mcp")
  })

  it("says where to set the url when there is none and no Claude Code server", async () => {
    const result = await checkItsaplan({ settings: {}, env: {}, claudeConfigPath: nowhere, connectClient: fakeServer().connectClient })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("adapters.itsaplan.url"), fix: expect.stringContaining("FL0_ITSAPLAN_TOKEN in .fl0/.env") })
  })

  it("says the key was refused, without repeating it", async () => {
    const result = await checkItsaplan({ settings: { url: URL, token: `${TOKEN}-old` }, env: {}, connectClient: fakeServer().connectClient })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("401"), fix: expect.stringContaining("current API key") })
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })

  it("says a url that isn't one is not valid", async () => {
    const result = await checkItsaplan({ settings: { url: "plan.example.com" }, env: {}, connectClient: fakeServer().connectClient })

    expect(result).toMatchObject({ ok: false, message: "itsaplan: url is not an http(s) URL" })
  })

  it("is the adapter's own check, and the adapter connects with the same settings", async () => {
    const server = fakeServer()
    const adapter = createItsaplan({ settings: { url: URL }, env: { FL0_ITSAPLAN_TOKEN: TOKEN }, connectClient: server.connectClient })

    expect(await adapter.check!()).toMatchObject({ ok: true })
    await adapter.connect()
    expect(server.seen).toHaveLength(2)
    expect(server.seen[1]).toEqual(server.seen[0])
  })
})
