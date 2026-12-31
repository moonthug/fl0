import { eq } from "drizzle-orm"
import type { Db } from "./client.ts"
import { flowSwitches } from "./schema.ts"

// runIds are the Runs that switched it off, when fl0 did so after failures in a row (ADR 0034).
export type FlowSwitchState = { enabled: boolean; by: string; at: string; runIds?: string[] }

const read = (r: typeof flowSwitches.$inferSelect): FlowSwitchState => ({ enabled: r.enabled, by: r.by, at: r.at, ...(r.runIds && { runIds: r.runIds }) })

// Each Flow's on/off switch in this fl0, read before a trigger starts a Run; a Flow with no row has never been switched.
export class FlowSwitches {
  constructor(private readonly db: Db) {}

  get(flowId: string): FlowSwitchState | undefined {
    const row = this.db.select().from(flowSwitches).where(eq(flowSwitches.flowId, flowId)).get()

    return row && read(row)
  }

  // Switching on clears runIds, so a Flow switched back on starts its count of failures again.
  set(flowId: string, enabled: boolean, by: string, runIds?: string[]): FlowSwitchState {
    const kept = !enabled && runIds?.length ? runIds : undefined
    const state = { enabled, by, at: new Date().toISOString() }
    const row = { ...state, runIds: kept ?? null }
    this.db.insert(flowSwitches).values({ flowId, ...row }).onConflictDoUpdate({ target: flowSwitches.flowId, set: row }).run()

    return { ...state, ...(kept && { runIds: kept }) }
  }

  all(): Map<string, FlowSwitchState> {
    return new Map(this.db.select().from(flowSwitches).all().map(r => [r.flowId, read(r)]))
  }
}
