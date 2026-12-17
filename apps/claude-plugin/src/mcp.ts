import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { Client } from "./client.ts"
import type { Project } from "./project.ts"
import { createTools } from "./tools.ts"

// The MCP server without a transport, so tests connect it in memory and server.ts over stdio.
export function createMcpServer(client: Client, project: Project): McpServer {
  const server = new McpServer({ name: "fl0", version: "0.0.1" })
  for (const tool of createTools(client, project)) server.registerTool(tool.name, { description: tool.description, inputSchema: tool.inputSchema }, tool.handler)

  return server
}
