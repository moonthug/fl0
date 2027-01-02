import type { FlowVersions, SqliteEventLog } from "@fl0/db"
import { AgentSlots, type SlotHolder, type SlotUsage } from "@fl0/engine"
import { PROVIDER_IDS } from "@fl0/graph"
import type { AgentsLimits } from "./config/config.ts"

// The pool fl0.yaml's agents block sets up for this folder.
export function slotsOf(agents: AgentsLimits): AgentSlots {
  const perProvider = Object.fromEntries(PROVIDER_IDS.flatMap(id => (agents[id] === undefined ? [] : [[id, agents[id]]])))

  return new AgentSlots({ max: agents.max, perProvider })
}

export type SlotsInUse = SlotUsage & { holders: SlotHolder[]; queued: SlotHolder[] }

// Read from the event log, so the server sees the agents a watcher in another process runs too.
export function slotsInUse({ log, versions }: { log: SqliteEventLog; versions: FlowVersions }, agents: AgentsLimits): SlotsInUse {
  const holders: SlotHolder[] = []
  const queued: SlotHolder[] = []
  for (const run of log.runs({ status: ["running"] })) {
    const flow = versions.forRun(run.id) ?? versions.get(run.flowId, run.flowVersion, run.flowHash)?.flow
    const last = new Map<string, string>()
    for (const e of log.read(run.id)) if ("nodeId" in e && e.kind !== "node.log" && e.kind !== "channel.failed") last.set(e.nodeId, e.kind === "node.retrying" && e.until ? "waiting for its reset" : e.kind)
    for (const [nodeId, kind] of last) {
      const node = flow?.nodes.find(n => n.id === nodeId)
      if (node?.type !== "agent") continue
      const holder = { runId: run.id, flowId: run.flowId, nodeId, provider: node.provider ?? "claude" }
      if (kind === "node.started" || kind === "node.retrying") holders.push(holder)
      if (kind === "node.queued") queued.push(holder)
    }
  }
  const byProvider: SlotUsage["byProvider"] = {}
  for (const id of PROVIDER_IDS) {
    const inUse = holders.filter(h => h.provider === id).length
    if (inUse || agents[id] !== undefined) byProvider[id] = { inUse, ...(agents[id] !== undefined && { max: agents[id] }) }
  }

  return { inUse: holders.length, ...(agents.max !== undefined && { max: agents.max }), byProvider, holders, queued }
}
