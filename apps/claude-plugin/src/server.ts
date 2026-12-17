import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { createClient } from "./client.ts"
import { createMcpServer } from "./mcp.ts"
import { createProject, projectDir } from "./project.ts"

// Claude Code starts this file (see mcpServers in .claude-plugin/plugin.json) and speaks MCP to it over stdio.
await createMcpServer(createClient(), createProject(projectDir(process.env))).connect(new StdioServerTransport())
