import type { Adapter, TriggerQueue } from "@fl0/adapters"
import type { Flow } from "@fl0/graph"

// Reads the queue of the Flow's first trigger that has one, or of trigger `nodeId`; undefined when none does.
export function queueOf(flow: Flow, adapters: Record<string, Adapter>, nodeId?: string): (() => Promise<TriggerQueue>) | undefined {
  for (const node of flow.nodes) {
    if (nodeId !== undefined && node.id !== nodeId) continue
    if (node.type !== "trigger" || node.source !== "adapter" || !node.adapter || !node.event) continue
    const read = adapters[node.adapter]?.triggers[node.event]?.queue
    if (read) return () => read(node.config)
  }
}
