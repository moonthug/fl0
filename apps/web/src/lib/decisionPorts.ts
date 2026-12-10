import type { FlowEdge } from "@fl0/graph"

export const YES = "yes"
export const NO_BOTTOM = "no-bottom"
export const NO_TOP = "no-top"

// The ways a decision's `when` tests for false; spacing may vary only where JSONata allows it.
const NO_WHEN = /^\s*(?:output\s*=\s*false|not\s+output|\$not\s*\(\s*output\s*\))\s*$/

// A decision's no Edge: its `when` tests for false or, with no `when`, it is labelled "no".
export function isNoEdge(edge: Pick<FlowEdge, "when" | "label">): boolean {
  if (edge.when !== undefined) return NO_WHEN.test(edge.when)

  return edge.label?.trim().toLowerCase() === "no"
}

// The no port faces the target: top only when its centre is strictly above the decision's.
export function noSide(decisionCentreY: number, targetCentreY: number): "top" | "bottom" {
  return targetCentreY < decisionCentreY ? "top" : "bottom"
}

// What a hand-drawn Edge from a decision port starts with.
export function edgeForHandle(handle: string | null | undefined): Pick<FlowEdge, "when" | "label"> {
  if (handle === NO_BOTTOM || handle === NO_TOP) return { when: "output = false", label: "no" }
  if (handle === YES) return { when: "output = true", label: "yes" }

  return {}
}
