import type { NodeType } from "@fl0/graph"
import type { RunNodeStatus } from "./runOverlay.ts"
import type { CanvasNode } from "./toFlow.ts"

// The minimap fills from a colour, not a class, so these restate app.css's --color-node-* (its test keeps them equal).
export const TYPE_HUE: Record<NodeType, string> = {
  trigger: "#dfe4ff",
  agent: "#8592ff",
  script: "#4fc1c6",
  gate: "#f5a24b",
  decision: "#f7e463",
  store: "#56a8f5",
  human: "#e58fd0",
  subflow: "#aab3d8",
  end: "#8fd49a",
}

// The same colours as a Run's pips, so the minimap and the canvas say the same thing.
const STATE: Record<RunNodeStatus["kind"], string> = {
  finished: "#7be0a6",
  failed: "#ff6b4e",
  running: "#ececf1",
  waiting: "#f7e463",
  "timed-out": "#9a9aa6",
  stopped: "#9a9aa6",
  queued: "#8a8a96",
  paused: "#8a8a96",
}

export const UNTOUCHED = "#3a3a42"
// The run marker is no Node of the Flow, so the minimap leaves it out.
const UNDRAWN = "transparent"

export function typeColor(n: CanvasNode): string {
  return n.type === "step" ? TYPE_HUE[n.data.node.type] : UNDRAWN
}

export function runColor(n: CanvasNode): string {
  if (n.type !== "step") return UNDRAWN
  const { node, run, untouched } = n.data
  if (!run || untouched) return UNTOUCHED
  // A reached End that failed is never green, as on its card.
  if (node.type === "end" && node.outcome === "failed" && run.status.kind === "finished") return STATE.failed
  return STATE[run.status.kind]
}
