import { eq } from "drizzle-orm"
import type { Db } from "./client.ts"
import { flowSwitches } from "./schema.ts"

export type FlowSwitchState = { enabled: boolean; by: string; at: string }

// Each Flow's on/off switch in this fl0, read before a trigger starts a Run; a Flow with no row has never been switched.
export class FlowSwitches {
  constructor(private readonly db: Db) {}

  get(flowId: string): FlowSwitchState | undefined {
    const row = this.db.select().from(flowSwitches).where(eq(flowSwitches.flowId, flowId)).get()

    return row && { enabled: row.enabled, by: row.by, at: row.at }
  }

  set(flowId: string, enabled: boolean, by: string): FlowSwitchState {
    const state = { enabled, by, at: new Date().toISOString() }
    this.db.insert(flowSwitches).values({ flowId, ...state }).onConflictDoUpdate({ target: flowSwitches.flowId, set: state }).run()

    return state
  }

  all(): Map<string, FlowSwitchState> {
    return new Map(this.db.select().from(flowSwitches).all().map(r => [r.flowId, { enabled: r.enabled, by: r.by, at: r.at }]))
  }
}
