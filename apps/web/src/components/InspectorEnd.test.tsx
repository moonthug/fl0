// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import type { Flow } from "@fl0/graph"
import { afterEach, describe, expect, it, vi } from "vitest"
import { emptyFlow } from "../lib/draft.ts"
import { Inspector } from "./Inspector.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock("../lib/api.ts", () => ({ api: { catalog: () => new Promise(() => {}) } }))

const flow: Flow = {
  ...emptyFlow(),
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", config: {}, join: "any", x: 0, y: 0 },
    { id: "done", type: "end", label: "Done", outcome: "succeeded", join: "any", x: 300, y: 0 },
  ],
  edges: [{ id: "s-d", from: { node: "start", port: "out" }, to: { node: "done", port: "in" } }],
}

let unmount = () => {}
afterEach(() => unmount())

function inspect(updateNode = vi.fn()) {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const noop = () => {}
  act(() => root.render(<Inspector flow={flow} issues={[]} selection={{ kind: "node", id: "done" }} flowIds={[]} updateFlow={noop} updateNode={updateNode} updateEdge={noop} onSelect={noop} onClose={noop} />))
  unmount = () => { act(() => root.unmount()); host.remove() }

  return { host, updateNode }
}

describe("Inspector on an End", () => {
  it("offers succeeded and failed for its outcome, and changing it updates the node", () => {
    const { host, updateNode } = inspect()
    const select = host.querySelector<HTMLSelectElement>("select#field-outcome")!

    expect([...select.options].map(o => o.value)).toEqual(["succeeded", "failed"])
    act(() => {
      select.value = "failed"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(updateNode).toHaveBeenCalledWith("done", { outcome: "failed" })
  })

  it("edits its reason", () => {
    const { host } = inspect()

    expect(host.querySelector("label[for=field-reason]")).not.toBeNull()
  })
})
