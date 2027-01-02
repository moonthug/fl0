import { existsSync, readFileSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { NODE_TYPES, PORTS, RUN_PORTS, RUN_SOURCE, validateFlow } from "@fl0/graph"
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

  // The draw-flow skill, split into its frontmatter and body, with the Flow its worked example draws.
  const skill = () => {
    const [, frontmatter, body] = read("skills/draw-flow/SKILL.md").split(/^---$/m)

    return { frontmatter: frontmatter!, body: body!, example: JSON.parse(/^```json\n([\s\S]*?)^```/m.exec(body!)![1]!) as unknown }
  }

  it("has the skill draw-flow, which says when to use it", () => {
    const { frontmatter } = skill()

    expect(frontmatter).toMatch(/^name: draw-flow$/m)
    expect(frontmatter).toMatch(/^description: \S/m)
  })

  it("has the skill save the Flow, fix its issues and give the canvas link, in fl0's words", () => {
    const { body } = skill()

    for (const toolName of ["up", "list_flows", "save_flow"]) expect(body).toContain(`\`${toolName}\` tool`)
    expect(body).toContain('"version": 0')
    expect(body).toContain("#editor-<id>")
    expect(body).not.toMatch(/workflow|pipeline/i)
  })

  it.each(NODE_TYPES)("has the skill say what a %s Node needs and the Ports it leaves on", type => {
    const row = skill().body.split("\n").find(line => line.startsWith(`| \`${type}\` |`))

    expect(row).toBeDefined()
    for (const port of PORTS[type]) expect(row).toContain(`\`${port.id}\``)
  })

  it("has the skill say where failures go: the run's error Port", () => {
    expect(skill().body).toContain(`"from": { "node": "${RUN_SOURCE}", "port": "${RUN_PORTS[0]!.id}" }`)
  })

  it("has the skill say when to add notes, with a note in its worked example beside a limit chosen on purpose", () => {
    const { body, example } = skill()
    const result = validateFlow(example, { skills: [], adapters: {} })
    const notes = result.ok ? result.flow.notes ?? [] : []

    expect(body).toContain("## Notes")
    expect(body).toMatch(/four or more Nodes/)
    expect(body).toMatch(/limit, model choice or loop bound/)
    expect(notes.length).toBeGreaterThan(0)
    expect(notes.some(n => n.text.includes("1440") || /a day/i.test(n.text))).toBe(true)
  })

  it("has a worked example in the skill that is a valid Flow, asking a person on the canvas", () => {
    const { example } = skill()
    const result = validateFlow(example, { skills: [], adapters: {} })

    expect(result).toMatchObject({ ok: true, warnings: [] })
    expect(example).toMatchObject({ version: 0 })
    expect(result.ok && result.flow.nodes.filter(n => n.type === "human").map(n => n.channels)).toEqual([[{ type: "ui" }]])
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
