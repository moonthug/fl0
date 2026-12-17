import { existsSync, readFileSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { describe, expect, it } from "vitest"
import { createClient, type Fetch } from "./client.ts"
import { createMcpServer } from "./mcp.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const read = (path: string) => readFileSync(`${root}${path}`, "utf8")

describe("the plugin's files", () => {
  it("is the plugin fl0", () => {
    expect(JSON.parse(read(".claude-plugin/plugin.json"))).toMatchObject({ name: "fl0" })
  })

  it("starts its MCP server from a file that exists, and passes FL0_URL on", () => {
    const { fl0 } = JSON.parse(read(".claude-plugin/plugin.json")).mcpServers
    const paths = [fl0.command, ...fl0.args].filter((a: string) => a.includes("${CLAUDE_PLUGIN_ROOT}/src/"))

    expect(paths).toHaveLength(1)
    expect(existsSync(paths[0].replace("${CLAUDE_PLUGIN_ROOT}/", root))).toBe(true)
    expect(fl0.env.FL0_URL).toContain("FL0_URL")
  })

  // The one command file, split into its frontmatter and a section per subcommand, keyed by heading.
  const command = () => {
    const [, frontmatter, body] = read("commands/fl0.md").split(/^---$/m)
    const [intro, ...sections] = body!.split(/^## /m)

    return { frontmatter: frontmatter!, body: body!, intro: intro!, sections: Object.fromEntries(sections.map(s => [s.slice(0, s.indexOf("\n")).trim(), s])) }
  }

  it("has one command, fl0, so the ticket's /fl0 run, /fl0 status and /fl0 answer are typed as written", () => {
    const { frontmatter, body, intro, sections } = command()

    expect(readdirSync(`${root}commands`)).toEqual(["fl0.md"])
    expect(frontmatter).toMatch(/^description: \S/m)
    expect(frontmatter).toMatch(/^argument-hint: up .*down.*run.*status.*answer/m)
    expect(intro).toContain("$ARGUMENTS")
    expect(Object.keys(sections)).toEqual(["`up [--host]`", "`down`", "`run <flow> [key=value…]`", "`status [run]`", "`answer <run> <text>`"])
    expect(body).not.toMatch(/workflow|pipeline|\/fl0:/i)
  })

  it.each([["`up [--host]`", "up"], ["`down`", "down"], ["`run <flow> [key=value…]`", "start_run"], ["`status [run]`", "get_run"], ["`answer <run> <text>`", "answer"]])("has the subcommand %s, which calls %s", (heading, toolName) => {
    expect(command().sections[heading]).toContain(`\`${toolName}\` tool`)
  })

  it.each(["`run <flow> [key=value…]`", "`status [run]`"])("says under %s how to answer a waiting Node", heading => {
    expect(command().sections[heading]).toContain("`/fl0 answer <run> <text>`")
  })
})

describe("the MCP server", () => {
  const connect = async (fetch: Fetch) => {
    const [near, far] = InMemoryTransport.createLinkedPair()
    await createMcpServer(createClient({ baseUrl: "http://fl0", fetch }), { up: async () => "", down: async () => "" }).connect(far)
    const session = new Client({ name: "test", version: "0" })
    await session.connect(near)

    return session
  }

  it("offers its tools to a session", async () => {
    const session = await connect(async () => new Response("[]"))

    const { tools } = await session.listTools()

    expect(tools.map(t => t.name)).toEqual(["up", "down", "list_flows", "start_run", "get_run", "answer", "save_flow"])
    expect(tools.find(t => t.name === "answer")!.inputSchema.required).toEqual(["runId", "nodeId", "answer"])
  })

  it("answers a tool call with what the fl0 API said", async () => {
    const session = await connect(async () => new Response(JSON.stringify({ runId: "r1" }), { status: 202 }))

    const result = await session.callTool({ name: "start_run", arguments: { flowId: "a" } })

    expect(result.content).toEqual([{ type: "text", text: JSON.stringify({ runId: "r1" }, null, 2) }])
  })
})
