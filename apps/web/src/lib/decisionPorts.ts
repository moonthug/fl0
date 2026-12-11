import type { FlowEdge } from "@fl0/graph"

// Until the canvas reads ports, it tells a decision's no edge as the graph's upgrade does.
export { isNoEdge } from "@fl0/graph"

export const YES = "yes"
export const NO_BOTTOM = "no-bottom"
export const NO_TOP = "no-top"

// The no port faces the target: top only when its centre is strictly above the decision's.
export function noSide(decisionCentreY: number, targetCentreY: number): "top" | "bottom" {
  return targetCentreY < decisionCentreY ? "top" : "bottom"
}

// What a hand-drawn Edge from a decision port starts with.
export function edgeForHandle(handle: string | null | undefined): Pick<FlowEdge, "port" | "when" | "label"> {
  if (handle === NO_BOTTOM || handle === NO_TOP) return { port: "no", when: "output = false", label: "no" }
  if (handle === YES) return { port: "yes", when: "output = true", label: "yes" }

  return {}
}
