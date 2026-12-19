import { PORTS, portOf, type Flow, type FlowEdge, type NodeType, type PortKind } from "@fl0/graph"

// React Flow needs handle ids unique on a node, so the decision's second no handle, at its top, has its own id.
export const NO_TOP = "no-top"

// The port a handle draws; the loop handle is routing, not a port.
export function portOfHandle(handle: string | null | undefined): string | undefined {
  if (!handle || handle.startsWith("loop-")) return undefined

  return handle === NO_TOP ? "no" : handle
}

// The no port faces the target: top only when its centre is strictly above the decision's.
export function noSide(decisionCentreY: number, targetCentreY: number): "top" | "bottom" {
  return targetCentreY < decisionCentreY ? "top" : "bottom"
}

// Full class strings, so Tailwind and app.css see them whole.
const HANDLE_CLASS: Record<PortKind, string> = { out: "handle-out", branch: "handle-branch", timeout: "handle-timeout" }

export function handleClass(kind: PortKind): string {
  return HANDLE_CLASS[kind]
}

// The port the canvas draws an edge on: its own when its source has it, else the source's default, so a mismatched edge stays drawn and selectable while validation flags it.
export function drawnPort(edge: Pick<FlowEdge, "from" | "port">, flow: Pick<Flow, "nodes">): string | undefined {
  const port = portOf(edge, flow)
  const type = flow.nodes.find(n => n.id === edge.from)?.type
  if (!type) return port

  return PORTS[type].some(p => p.id === port) ? port : PORTS[type][0]?.id
}

// The ports an edge leaves by, from its handles: the no port from either side, and a back edge underneath from the first port.
export function usedPorts(type: NodeType, handles: readonly (string | null | undefined)[]): Set<string> {
  return new Set(handles.flatMap(h => {
    const port = h === "loop-out" ? PORTS[type][0]?.id : portOfHandle(h)
    return port === undefined ? [] : [port]
  }))
}
