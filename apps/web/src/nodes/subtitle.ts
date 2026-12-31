import type { Flow } from "@fl0/graph"

type Node = Flow["nodes"][number]

// The browser has no adapter schemas, so the queue trigger's default concurrency is restated here.
const DEFAULT_CONCURRENCY: Record<string, number> = { "issue.queue": 1 }

// What an adapter trigger listens for, and how many Runs it keeps going when it has a limit; why an End closes its branch, as its chip already shows how.
// In a Subflow, the manual trigger is its inputs, so it lists their keys (ADR 0031).
export function subtitle(node: Node, subflow = false): string | undefined {
  if (subflow && node.type === "trigger" && node.source === "manual") return `Inputs: ${node.inputs?.map(i => i.key).join(", ") || "none"}`
  if (node.type === "end") return node.reason || node.outcome
  if (node.type !== "trigger" || node.source !== "adapter" || !node.event) return undefined
  const concurrency = node.config.concurrency ?? DEFAULT_CONCURRENCY[node.event]

  return concurrency === undefined ? node.event : `${node.event} · ×${concurrency}`
}
