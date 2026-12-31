// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow } from "@fl0/graph"
import type { QueueAnswer } from "../lib/api.ts"
import { emptyFlow } from "../lib/draft.ts"
import { Inspector, type Selection } from "./Inspector.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const flowQueue = vi.fn<(id: string, node?: string) => Promise<QueueAnswer>>()
vi.mock("../lib/api.ts", () => ({
  api: {
    flowQueue: (id: string, node?: string) => flowQueue(id, node),
    // The catalog and pickers read these; the queue needs none of them.
    catalog: async () => ({}), skills: async () => [], channels: async () => [],
  },
}))

const flow: Flow = {
  ...emptyFlow(), id: "ticket-to-pr", version: 3,
  nodes: [
    { id: "queue", type: "trigger", label: "Queue", source: "adapter", adapter: "itsaplan", event: "issue.queue", config: { project: "PROJ" }, x: 0, y: 0 },
    { id: "s", type: "script", label: "S", cmd: ["true"], x: 300, y: 0 },
  ] as Flow["nodes"],
}

const noop = () => {}
let host: HTMLElement
let unmount = () => {}
const render = async (selection: Selection) => {
  const root = createRoot(host)
  await act(async () => root.render(
    <Inspector flow={flow} issues={[]} selection={selection} flowIds={["ticket-to-pr"]} updateFlow={noop} updateNode={noop} updateEdge={noop} onSelect={noop} onClose={noop} />,
  ))
  unmount = () => act(() => root.unmount())
}
beforeEach(() => {
  flowQueue.mockReset()
  flowQueue.mockResolvedValue({ queue: { ready: [{ key: "PROJ-21", title: "Rate-limit the search API" }], skipped: [] } })
  host = document.createElement("div")
  document.body.append(host)
})
afterEach(() => { unmount(); host.remove() })

describe("the Inspector on a trigger", () => {
  it("shows the queue of the selected adapter trigger", async () => {
    await render({ kind: "node", id: "queue" })

    expect(flowQueue).toHaveBeenCalledWith("ticket-to-pr", "queue")
    expect(host.querySelector('[aria-label="Ticket queue"]')?.textContent).toContain("PROJ-21")
  })

  it("reads no queue for a Node that isn't a trigger", async () => {
    await render({ kind: "node", id: "s" })

    expect(flowQueue).not.toHaveBeenCalled()
    expect(host.querySelector('[aria-label="Ticket queue"]')).toBeNull()
  })
})
