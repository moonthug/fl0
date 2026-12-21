import type { Flow } from "./schema.ts"

type Trigger = Extract<Flow["nodes"][number], { type: "trigger" }>

export type ChangedTrigger = { nodeId: string; label: string; from: "adapter" | "cron" }

// A copy of a Flow under a new id, with every adapter and cron trigger made manual so it can't race the original for the same events.
export function copyFlow(flow: Flow, id: string, name?: string): { flow: Flow; changedTriggers: ChangedTrigger[] } {
  const changedTriggers: ChangedTrigger[] = []
  const nodes = flow.nodes.map(node => {
    if (node.type !== "trigger" || node.source === "manual") return node
    changedTriggers.push({ nodeId: node.id, label: node.label, from: node.source })
    // Only what a manual trigger reads is kept, so the copy validates without the adapter's settings.
    const { cron: _c, catchupMin: _m, overlap: _o, adapter: _a, event: _e, config: _s, ...rest } = node
    const manual: Trigger = { ...rest, source: "manual", config: {} }

    return manual
  })

  return { flow: { ...flow, id, ...(name && { name }), version: 0, nodes }, changedTriggers }
}
