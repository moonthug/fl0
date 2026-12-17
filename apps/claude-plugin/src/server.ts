import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { createClient } from "./client.ts"
import { createMcpServer } from "./mcp.ts"

// Claude Code starts this file (see mcpServers in .claude-plugin/plugin.json) and speaks MCP to it over stdio.
await createMcpServer(createClient()).connect(new StdioServerTransport())
