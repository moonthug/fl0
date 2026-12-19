import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { checkAdapter } from "./check.ts"

describe("checkAdapter", () => {
  const before = process.env.HOME
  afterEach(() => {
    process.env.HOME = before
  })

  it("has itsaplan read Claude Code's MCP servers from ~/.claude.json, as fl0 up does, whatever CLAUDE_CONFIG_DIR is", async () => {
    const root = mkdtempSync(join(tmpdir(), "fl0-init-check-"))
    const home = join(root, "home")
    mkdirSync(join(home, ".claude-work"), { recursive: true })
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: {} }))
    writeFileSync(join(home, ".claude-work/.claude.json"), JSON.stringify({ mcpServers: { plan: { url: "http://127.0.0.1:9/mcp" } } }))
    process.env.HOME = home

    const result = await checkAdapter("itsaplan", { folder: root, env: { CLAUDE_CONFIG_DIR: join(home, ".claude-work") } })

    expect(result).toMatchObject({ ok: false })
    expect(result!.message).toContain(join(home, ".claude.json"))
    expect(result!.message).not.toContain(".claude-work")
  })

  it("has no check for an adapter it doesn't know", async () => {
    expect(await checkAdapter("nope", { folder: tmpdir(), env: {} })).toBeUndefined()
  })
})
