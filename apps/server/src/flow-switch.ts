import { FlowSwitches, type Db, type FlowSwitchState } from "@fl0/db"

// by is who switched it, or fl0.yaml for its starting state; null with at for a Flow nobody has switched.
export type FlowSwitchRead = { enabled: boolean; by: string | null; at: string | null }

// A Flow's switch as this fl0 reads it: the database once someone has switched it, else fl0.yaml's flows.off (ADR 0022).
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

  set(flowId: string, enabled: boolean, by: string): FlowSwitchState {
    if (!this.switches) throw new Error("no database to keep the switch in")

    return this.switches.set(flowId, enabled, by)
  }
}
