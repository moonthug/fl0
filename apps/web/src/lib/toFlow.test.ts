import { describe, expect, it } from "vitest"
import type { Flow } from "@fl0/graph"
import { emptyFlow } from "./draft.ts"
import { toFlow } from "./toFlow.ts"

const flow: Flow = {
  ...emptyFlow(),
  nodes: [
    { id: "a", type: "script", label: "A", cmd: ["true"], x: 0, y: 0 },
    { id: "b", type: "script", label: "B", cmd: ["true"], x: 300, y: 0 },
  ] as Flow["nodes"],
  edges: [
    { id: "a-b", from: "a", to: "b" },
    { id: "b-b", from: "b", to: "b", label: "again", maxTraversals: 1 },
  ],
}

describe("toFlow", () => {
  it("draws a self-loop as a loop edge, and others as smoothstep", () => {
    const types = Object.fromEntries(toFlow(flow).edges.map(e => [e.id, e.type]))

    expect(types).toEqual({ "a-b": "smoothstep", "b-b": "loop" })
  })

  it("labels a self-loop with its label and limit", () => {
    expect(toFlow(flow).edges.find(e => e.id === "b-b")?.label).toBe("again · max 1")
  })
})
