import { defineAdapter } from "../adapter.ts"
import { itsaplanChannel } from "./channel.ts"
import type { Env } from "../settings.ts"
import { resolveSettings } from "../settings.ts"
import { checkItsaplan } from "./check.ts"
import { connectPlanClient, resolvePlanConfig, type PlanClient, type PlanConfig } from "./client.ts"
import { itsaplanOps } from "./ops.ts"
import { Plan, type OpenPullRequests } from "./plan.ts"
import { itsaplanSettings, type ItsaplanSettings } from "./settings.ts"
import { itsaplanTriggers } from "./triggers.ts"

export { resolvePlanConfig, type PlanClient, type PlanConfig } from "./client.ts"
export { itsaplanSettings, type ItsaplanSettings } from "./settings.ts"
export { checkItsaplan } from "./check.ts"
export { Issue, StateType, type OpenPullRequest, type OpenPullRequests } from "./plan.ts"

export interface ItsaplanOptions {
  // `adapters.itsaplan` from fl0.yaml; each FL0_ITSAPLAN_* variable that is set wins over it.
  settings?: ItsaplanSettings
  // Where FL0_ITSAPLAN_* is read from, process.env unless a test or the config loader passes its own.
  env?: Env
  // Claude Code's config, read for the MCP server named by `server` when no url is set; ~/.claude.json by default.
  claudeConfigPath?: string
  // Inject a client in tests; otherwise one is made from the settings or Claude Code's "plan" MCP server.
  client?: () => Promise<PlanClient>
  // Opens the MCP connection; tests fake the server here to see the settings it was given.
  connectClient?: (config: PlanConfig) => Promise<PlanClient>
  // The open PRs from a branch, so the queue can take a ticket that stacks on its blocker's PR; left out, nothing stacks.
  openPullRequests?: OpenPullRequests
  pollIntervalSec?: number
  onError?: (trigger: string, error: unknown) => void
  log?: (line: string) => void
}

// An MCP client of the itsaplan server. Columns are chosen by stateType, ids resolved per project.
export function createItsaplan(options: ItsaplanOptions = {}) {
  let plan: Promise<Plan> | undefined
  // Settings are read on connect, never at import, so validate and tests run without them.
  const openClient = async () => {
    const env = resolveSettings(itsaplanSettings, options.settings, options.env ?? process.env).env

    return (options.connectClient ?? connectPlanClient)(await resolvePlanConfig(env, options.claudeConfigPath))
  }
  // FL0_ITSAPLAN_TICKET_URL or ticketUrl, read on use like the rest; left out or invalid, keys have no links.
  const ticketUrl = () => {
    const resolved = resolveSettings(itsaplanSettings, options.settings, options.env ?? process.env)
    return resolved.invalid.some(i => i.key === "ticketUrl") ? undefined : resolved.values.ticketUrl
  }
  const connect = () => {
    plan ??= (options.client ?? openClient)().then(c => new Plan(c, options.openPullRequests))
    // A failed connect is retried on next use instead of poisoning the adapter.
    plan.catch(() => (plan = undefined))
    return plan
  }
  // Triggers and the channel poll on the same interval and report errors the same way.
  const intervalSec = options.pollIntervalSec ?? 30
  const onError = options.onError ?? ((source: string, error: unknown) => console.error(`itsaplan ${source}: ${(error as Error).message ?? error}`))
  return defineAdapter({
    id: "itsaplan",
    settings: itsaplanSettings,
    check: () => checkItsaplan(options),
    // itsaplan's own mark, which Simple Icons doesn't carry; each element sets its own fill or stroke.
    icon: { viewBox: "0 0 32 32", body: `<rect x="13" y="14.3" width="6" height="3.4" rx="1.7" fill="currentColor" opacity="0.4"/><circle cx="9.5" cy="16" r="6" fill="currentColor"/><rect x="17" y="10.5" width="11" height="11" rx="3.4" fill="none" stroke="currentColor" stroke-width="3"/>` },
    connect: async () => void (await connect()),
    ops: itsaplanOps(connect),
    triggers: itsaplanTriggers(connect, {
      defaultIntervalSec: intervalSec,
      ticketUrl,
      log: options.log ?? console.log,
      onError,
    }),
    channels: { itsaplan: itsaplanChannel(connect, { intervalSec, onError }) },
  })
}

export const itsaplan = createItsaplan()
