// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow } from "@fl0/graph"
import { emptyFlow } from "../lib/draft.ts"
import type { RunDetail, RunSummary } from "../lib/runLog.ts"
import { forgetRunHistory } from "../lib/useRunHistory.ts"
import { Inspector, type Selection } from "./Inspector.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const runs = vi.fn<() => Promise<RunSummary[]>>()
vi.mock("../lib/api.ts", () => ({
  api: {
    runs: async () => ({ items: await runs(), since: "s" }),
    limits: () => new Promise(() => {}),
    run: async (id: string): Promise<RunDetail> => ({
      ...run(id), events: [
        { runId: id, seq: 0, at: "2026-12-17T09:00:00Z", kind: "node.started", nodeId: "s" },
        { runId: id, seq: 1, at: "2026-12-17T09:00:00Z", kind: "node.finished", nodeId: "s", costUsd: 0.42 },
      ],
    }),
    // The catalog and pickers read these; the Flow's tabs need none of them.
    catalog: async () => ({}), skills: async () => [], channels: async () => [],
  },
  socketUrl: (id: string) => `ws://test/ws/runs/${id}`,
}))

const flow: Flow = { ...emptyFlow(), id: "f", version: 1, nodes: [{ id: "s", type: "script", label: "S", cmd: ["true"], x: 0, y: 0 }] as Flow["nodes"] }
const run = (id: string, over: Partial<RunSummary> = {}): RunSummary => ({
  id, flowId: "f", flowVersion: 1, status: "succeeded", startedAt: "2026-12-17T09:00:00Z", finishedAt: "2026-12-17T09:03:12Z", ...over,
})

const noop = () => {}
let host: HTMLElement
let render: (selection?: Selection) => Promise<void>
let unmount = () => {}
beforeEach(() => {
  // A node's Run tab follows the Run's stream for its limits; this one never sends anything.
  vi.stubGlobal("WebSocket", class { close() {} })
  runs.mockReset()
  forgetRunHistory()
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  render = selection => act(async () => root.render(
    <Inspector flow={flow} issues={[]} selection={selection} flowIds={["f"]} updateFlow={noop} updateNode={noop} updateEdge={noop} onSelect={noop} onClose={noop} />,
  ))
  unmount = () => {
    act(() => root.unmount())
    host.remove()
  }
})
afterEach(() => { unmount(); vi.unstubAllGlobals() })

const tab = (name: string) => [...host.querySelectorAll('[role="tab"]')].find(t => t.textContent === name) as HTMLElement
const open = (name: string) => act(async () => tab(name).click())

describe("the Flow's Last run tab", () => {
  it("charts the Flow's finished Runs, each a link to its Run", async () => {
    runs.mockResolvedValue([run("r1"), run("r2", { status: "failed" }), run("r3", { status: "stuck" }), run("r4", { flowId: "g" })])
    await render()
    await open("Last run")

    const cost = host.querySelector('svg[aria-label="Cost per run"]')!
    expect([...cost.querySelectorAll("a")].map(a => a.getAttribute("href")).sort()).toEqual(["#/runs/r1", "#/runs/r2", "#/runs/r3"])
    expect(host.querySelector('svg[aria-label="Duration per run"]')).not.toBeNull()
    expect(host.textContent).not.toContain("Policy")
  })

  it("says there are no runs yet, with no chart, for a Flow that has none", async () => {
    runs.mockResolvedValue([run("r4", { flowId: "g" })])
    await render()
    await open("Last run")

    expect(host.textContent).toContain("No runs yet")
    expect(host.querySelector("svg[aria-label]")).toBeNull()
  })

  it("says the same while the Flow's only Run is still going", async () => {
    runs.mockResolvedValue([run("r1", { status: "running", finishedAt: undefined })])
    await render()
    await open("Last run")

    expect(host.textContent).toContain("No runs yet")
    expect(host.querySelector("svg[aria-label]")).toBeNull()
  })

  it("says why when the Runs can't be read", async () => {
    runs.mockRejectedValue(new Error("offline"))
    await render()
    await open("Last run")

    expect(host.querySelector('[role="alert"]')!.textContent).toContain("Could not load runs: offline")
  })

  it("goes back to the Flow's settings on Config", async () => {
    runs.mockResolvedValue([run("r1")])
    await render()
    await open("Last run")
    await open("Config")

    expect(host.textContent).toContain("Policy")
    expect(host.querySelector('svg[aria-label="Cost per run"]')).toBeNull()
  })

  it("stays on Last run when the selection is cleared from a node's Last run", async () => {
    runs.mockResolvedValue([run("r1")])
    await render({ kind: "node", id: "s" })
    await open("Last run")
    await render()

    expect(tab("Last run").getAttribute("aria-selected")).toBe("true")
    expect(host.querySelector('svg[aria-label="Cost per run"]')).not.toBeNull()
  })
})

describe("a Node's Last run tab", () => {
  it("shows the Node panel of the Run it last ran in, as a Run's Logs tab does", async () => {
    const asked: string[] = []
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      asked.push(url)

      return new Response(JSON.stringify({ items: [{ attempt: 1, startedAt: "2026-12-17T09:00:00Z", endedAt: "2026-12-17T09:00:02Z", log: { entries: [] }, outcome: { kind: "finished", port: "out", output: { ok: true }, costUsd: 0.42 } }] }))
    }))
    runs.mockResolvedValue([run("r1")])
    await render({ kind: "node", id: "s" })
    await open("Last run")
    await act(async () => {})

    const panel = host.querySelector("[data-node-panel]")!
    expect(panel.getAttribute("aria-label")).toBe("S, attempt 1")
    expect([...panel.querySelectorAll('[role="tab"]')].map(t => t.textContent?.replace(/[^A-Za-z]/g, ""))).toEqual(["Input", "Process", "Output"])
    expect(panel.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain("Output")
    expect(asked).toContain("/api/runs/r1/nodes/s/attempts")
    expect(host.querySelector('select[aria-label="Run"]')).not.toBeNull()
  })
})
