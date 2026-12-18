import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { CREDENTIALS_IN_URL, hasCredentials } from "../settings.ts"

// The seam tests stub: one itsaplan MCP tool call in, its unwrapped `data` out.
export interface PlanClient {
  call(tool: string, args: Record<string, unknown>): Promise<unknown>
  close?(): Promise<void>
}

export interface PlanConfig {
  url: string
  headers: Record<string, string>
}

// Env wins so CI and pinned runs need no Claude Code config; the token is never stored in the repo.
export async function resolvePlanConfig(
  env: Record<string, string | undefined>,
  claudeConfigPath: string = join(homedir(), ".claude.json"),
): Promise<PlanConfig> {
  if (env.FL0_ITSAPLAN_URL) {
    const headers: Record<string, string> = {}
    if (env.FL0_ITSAPLAN_TOKEN) headers.Authorization = `Bearer ${env.FL0_ITSAPLAN_TOKEN}`
    return withoutCredentials({ url: env.FL0_ITSAPLAN_URL, headers }, "url")
  }
  const server = env.FL0_ITSAPLAN_SERVER ?? "plan"
  let parsed: { mcpServers?: Record<string, { url?: string; headers?: Record<string, string> }> }
  try {
    parsed = JSON.parse(await readFile(claudeConfigPath, "utf8"))
  } catch {
    throw new Error(`itsaplan: set adapters.itsaplan.url in fl0.yaml or FL0_ITSAPLAN_URL, or add an MCP server "${server}" to ${claudeConfigPath}`)
  }
  const entry = parsed.mcpServers?.[server]
  if (!entry?.url) throw new Error(`itsaplan: no MCP server "${server}" with a url in ${claudeConfigPath}`)
  return withoutCredentials({ url: entry.url, headers: entry.headers ?? {} }, `MCP server "${server}"'s url in ${claudeConfigPath}`)
}

// A password in the url would show in every error that names it, so it is refused without being repeated.
function withoutCredentials(config: PlanConfig, what: string): PlanConfig {
  if (hasCredentials(config.url)) throw new Error(`itsaplan: ${what} ${CREDENTIALS_IN_URL}`)

  return config
}

// Itsaplan tools answer with {ok, status, data} as JSON text; errors never echo request headers.
export function unwrap(tool: string, result: Record<string, unknown>): unknown {
  let body: unknown = result.structuredContent
  if (body === undefined) {
    const text = (result.content as { type: string; text?: string }[] | undefined)?.find(c => c.type === "text")?.text
    if (text === undefined) throw new Error(`itsaplan ${tool}: empty result`)
    try {
      body = JSON.parse(text)
    } catch {
      if (result.isError) throw new Error(`itsaplan ${tool}: ${text}`)
      return text
    }
  }
  const envelope = body as { ok?: boolean; status?: number; data?: unknown; error?: unknown }
  if (result.isError || envelope.ok === false) {
    const detail = typeof envelope.error === "string" ? envelope.error : JSON.stringify(envelope.error ?? envelope)
    throw new Error(`itsaplan ${tool} failed (${envelope.status ?? "error"}): ${detail}`)
  }
  return "data" in envelope ? envelope.data : body
}

export async function connectPlanClient(config: PlanConfig): Promise<PlanClient> {
  const client = new Client({ name: "fl0", version: "0.0.0" })
  const transport = new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers } })
  await client.connect(transport)
  return {
    call: async (tool, args) => unwrap(tool, await client.callTool({ name: tool, arguments: args })),
    close: () => client.close(),
  }
}
