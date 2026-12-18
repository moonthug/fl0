import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { checkItsaplan } from "./check.ts"
import type { PlanClient, PlanConfig } from "./client.ts"
import { createItsaplan } from "./index.ts"

const URL = "https://plan.example.com/mcp"
const TOKEN = "itsaplan-secret-token-1234"
const nowhere = join(tmpdir(), "fl0-no-such-claude.json")
const dir = mkdtempSync(join(tmpdir(), "fl0-itsaplan-check-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

// Claude Code's config, holding an MCP server whose key fl0 never declared.
function claudeConfig(url: string, key: string) {
  const path = join(dir, `claude-${Math.random()}.json`)
  writeFileSync(path, JSON.stringify({ mcpServers: { plan: { url, headers: { Authorization: `Bearer ${key}` } } } }))

  return path
}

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
    const result = await checkItsaplan({ settings: { url: URL }, env: { FL0_ITSAPLAN_TOKEN: `${TOKEN}-old` }, connectClient: fakeServer().connectClient })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("401"), fix: expect.stringContaining("current API key") })
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })

  it("hides a key from Claude Code's config that the server repeats, and points at that config", async () => {
    const claudeConfigPath = claudeConfig(URL, "CLAUDE-CFG-SECRET-999")
    const result = await checkItsaplan({ settings: {}, env: {}, claudeConfigPath, connectClient: fakeServer().connectClient })

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("401"), fix: expect.stringContaining(`MCP server "plan" in Claude Code's config`) })
    expect(JSON.stringify(result)).not.toContain("CLAUDE-CFG-SECRET-999")
  })

  it("names the user through Claude Code's MCP server when no url is set", async () => {
    const result = await checkItsaplan({ settings: {}, env: {}, claudeConfigPath: claudeConfig(URL, TOKEN), connectClient: fakeServer().connectClient })

    expect(result).toEqual({ ok: true, message: `Acts on itsaplan as build-bot, on ${URL} (Claude Code's MCP server "plan").` })
  })

  it("refuses a url carrying a username or password, from any source, without repeating them", async () => {
    const withPassword = "https://bot:hunter2pass@plan.example.com/mcp"
    const answers = [
      await checkItsaplan({ settings: { url: withPassword }, env: { FL0_ITSAPLAN_TOKEN: TOKEN }, connectClient: fakeServer().connectClient }),
      await checkItsaplan({ settings: {}, env: { FL0_ITSAPLAN_URL: withPassword }, connectClient: fakeServer().connectClient }),
      await checkItsaplan({ settings: {}, env: {}, claudeConfigPath: claudeConfig(withPassword, TOKEN), connectClient: fakeServer().connectClient }),
    ]
    const server = fakeServer()
    const adapter = createItsaplan({ settings: {}, env: { FL0_ITSAPLAN_URL: withPassword, FL0_ITSAPLAN_TOKEN: TOKEN }, connectClient: server.connectClient })
    const connectError = await adapter.connect().then(() => "", (e: Error) => e.message)

    for (const result of answers) {
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("username or password") })
      expect(JSON.stringify(result)).not.toMatch(/hunter2pass|bot:/)
    }
    expect(connectError).toMatch(/username or password/)
    expect(connectError).not.toMatch(/hunter2pass|bot:/)
    expect(server.seen).toEqual([])
  })

  it("refuses an API key written in fl0.yaml, without repeating it", async () => {
    const result = await checkItsaplan({ settings: { url: URL, token: TOKEN }, env: {}, connectClient: fakeServer().connectClient })

    expect(result).toEqual({ ok: false, message: "itsaplan: token is a secret, written in fl0.yaml", fix: expect.stringContaining("into .fl0/.env as FL0_ITSAPLAN_TOKEN") })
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
