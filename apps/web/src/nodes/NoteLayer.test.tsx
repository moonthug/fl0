// @vitest-environment happy-dom
import { ReactFlow, ReactFlowProvider } from "@xyflow/react"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it } from "vitest"
import type { Flow } from "@fl0/graph"
import { emptyFlow } from "../lib/draft.ts"
import { toFlow } from "../lib/toFlow.ts"
import { NodeCard } from "./NodeCard.tsx"
import { NoteCard } from "./NoteCard.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flow: Flow = {
  ...emptyFlow(),
  nodes: [{ id: "a", type: "script", label: "A", cmd: ["true"], x: 40, y: 40 }] as Flow["nodes"],
  notes: [{ id: "why", x: 0, y: 0, width: 400, height: 200, text: "## Why" }],
}

describe("a note's layer", () => {
  it("stays below every Node and Edge when selected, though React Flow raises a selected node", async () => {
    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    const nodes = toFlow(flow).nodes.map(n => ({ ...n, selected: true }))
    await act(async () => root.render(<ReactFlowProvider><div style={{ width: 800, height: 600 }}><ReactFlow nodes={nodes} edges={[]} nodeTypes={{ step: NodeCard, note: NoteCard }} /></div></ReactFlowProvider>))

    const z = (id: string) => Number(host.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!.style.zIndex)
    expect(z("note:why")).toBeLessThan(0)
    expect(z("note:why")).toBeLessThan(z("a"))
    act(() => root.unmount())
    host.remove()
  })
})
