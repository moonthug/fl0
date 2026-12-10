import { defineAdapter } from "../adapter.ts"
import { connectPlanClient, resolvePlanConfig, type PlanClient } from "./client.ts"
import { itsaplanOps } from "./ops.ts"
import { Plan } from "./plan.ts"
import { itsaplanTriggers } from "./triggers.ts"

export { resolvePlanConfig, type PlanClient } from "./client.ts"
export { Issue, StateType } from "./plan.ts"

export interface ItsaplanOptions {
  // Inject a client in tests; otherwise one is made from FL0_ITSAPLAN_URL or Claude Code's "plan" MCP server.
  client?: () => Promise<PlanClient>
  pollIntervalSec?: number
  onError?: (trigger: string, error: unknown) => void
  log?: (line: string) => void
}

// An MCP client of the itsaplan server. Columns are chosen by stateType, ids resolved per project.
export function createItsaplan(options: ItsaplanOptions = {}) {
  let plan: Promise<Plan> | undefined
  const connect = () => {
    plan ??= (options.client ?? (async () => connectPlanClient(await resolvePlanConfig())))().then(c => new Plan(c))
    // A failed connect is retried on next use instead of poisoning the adapter.
    plan.catch(() => (plan = undefined))
    return plan
  }
  return defineAdapter({
    id: "itsaplan",
    // itsaplan's own mark, which Simple Icons doesn't carry; each element sets its own fill or stroke.
    icon: { viewBox: "0 0 32 32", body: `<rect x="13" y="14.3" width="6" height="3.4" rx="1.7" fill="currentColor" opacity="0.4"/><circle cx="9.5" cy="16" r="6" fill="currentColor"/><rect x="17" y="10.5" width="11" height="11" rx="3.4" fill="none" stroke="currentColor" stroke-width="3"/>` },
    connect: async () => void (await connect()),
    ops: itsaplanOps(connect),
    triggers: itsaplanTriggers(connect, {
      defaultIntervalSec: options.pollIntervalSec ?? 30,
      log: options.log ?? console.log,
      onError: options.onError ?? ((trigger, error) => console.error(`itsaplan ${trigger}: ${(error as Error).message ?? error}`)),
    }),
  })
}

export const itsaplan = createItsaplan()
