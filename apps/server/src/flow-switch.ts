import { FlowSwitches, type Db, type FlowSwitchState } from "@fl0/db"

// by is who switched it, or fl0.yaml for its starting state; null with at for a Flow nobody has switched.
// runIds are the failed Runs in a row that switched it off, when fl0 did (ADR 0034).
export type FlowSwitchRead = { enabled: boolean; by: string | null; at: string | null; runIds?: string[] }

// fl0 switched the Flow off after failed Runs in a row, and nobody has switched it since.
export const pausedByFailures = (state: FlowSwitchRead): boolean => !state.enabled && (!!state.runIds?.length || !!state.by?.startsWith("fl0 ("))

// A Flow's switch as this fl0 reads it: the database once someone has switched it, else fl0.yaml's flows.off (ADR 0023).
export class FlowSwitch {
  private readonly switches?: FlowSwitches

  constructor(db: Db | undefined, private readonly off: readonly string[] = []) {
    this.switches = db && new FlowSwitches(db)
  }

  state(flowId: string): FlowSwitchRead {
    const row = this.switches?.get(flowId)
    if (row) return row

    return this.off.includes(flowId) ? { enabled: false, by: "fl0.yaml", at: null } : { enabled: true, by: null, at: null }
  }

  enabled(flowId: string): boolean {
    return this.state(flowId).enabled
  }

  set(flowId: string, enabled: boolean, by: string, runIds?: string[]): FlowSwitchState {
    if (!this.switches) throw new Error("no database to keep the switch in")

    return this.switches.set(flowId, enabled, by, runIds)
  }
}
