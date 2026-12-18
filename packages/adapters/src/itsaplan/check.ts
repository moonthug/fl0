import { answer, CheckProblem, type CheckResult, resolveSettings, secretValues, settingsProblem, shownUrl, step } from "../settings.ts"
import { connectPlanClient, resolvePlanConfig } from "./client.ts"
import type { ItsaplanOptions } from "./index.ts"
import { itsaplanSettings } from "./settings.ts"

const FIX_MISSING = "Set adapters.itsaplan.url in fl0.yaml to the server's MCP endpoint and FL0_ITSAPLAN_TOKEN in .fl0/.env to an API key, or add the MCP server to Claude Code."
const FIX_REFUSED = "Check url is itsaplan's MCP endpoint, and that FL0_ITSAPLAN_TOKEN in .fl0/.env is a current API key: create a new one in itsaplan's settings if not."
const fixClaudeServer = (server: string) => `Check the url and headers of the MCP server "${server}" in Claude Code's config, or set adapters.itsaplan.url in fl0.yaml and FL0_ITSAPLAN_TOKEN in .fl0/.env.`

// Connects to itsaplan with the settings and says which user fl0 acts as, on which server.
export function checkItsaplan(options: ItsaplanOptions = {}): Promise<CheckResult> {
  const resolved = resolveSettings(itsaplanSettings, options.settings, options.env ?? process.env)

  // Headers read from Claude Code's config carry a key fl0 never declared, so they are hidden too once known.
  const headers: string[] = []

  return answer(() => [...secretValues(itsaplanSettings, resolved), ...headers], async () => {
    const problem = settingsProblem(itsaplanSettings, resolved)
    if (problem) throw problem

    const config = await step(FIX_MISSING, () => resolvePlanConfig(resolved.env, options.claudeConfigPath))
    headers.push(...Object.values(config.headers), ...Object.values(config.headers).map(h => h.replace(/^\w+\s+/, "")))
    const fromClaude = !resolved.env.FL0_ITSAPLAN_URL
    const from = fromClaude ? ` (Claude Code's MCP server "${resolved.values.server}")` : ""
    const refused = fromClaude ? fixClaudeServer(resolved.values.server!) : FIX_REFUSED
    const client = await step(refused, () => (options.connectClient ?? connectPlanClient)(config))
    try {
      const me = (await step(refused, () => client.call("get_current_user", {}))) as { username?: unknown; name?: unknown; id?: unknown } | undefined
      const who = [me?.username, me?.name, me?.id].find(v => typeof v === "string" || typeof v === "number")
      if (who === undefined) throw new CheckProblem("itsaplan: get_current_user didn't say who the key belongs to", refused)

      return `Acts on itsaplan as ${who}, on ${shownUrl(config.url)}${from}.`
    } finally {
      await client.close?.().catch(() => {})
    }
  })
}
