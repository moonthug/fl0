// @vitest-environment happy-dom
import type { Viewport } from "@xyflow/react"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { diffFlows } from "@fl0/graph"
import { bugFix, bugFixNext } from "../lib/versions.fixtures.ts"
import { CompareCanvas } from "./CompareCanvas.tsx"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Each pane's props, so a test can move one pane as a pan or zoom would and read what the other was given.
type PaneProps = { viewport?: Viewport; onViewport?(v: Viewport): void }
const panes: PaneProps[] = []

vi.mock("../lib/api.ts", () => ({ api: { catalog: () => new Promise(() => {}) } }))
vi.mock("./ReadOnlyCanvas.tsx", () => ({
  ReadOnlyCanvas: (props: PaneProps) => {
    panes.push(props)
    return <div data-pane />
  },
}))

let unmount = () => {}
afterEach(() => unmount())

async function mount() {
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const before = bugFix()
  const after = bugFixNext()
  await act(async () => root.render(<CompareCanvas diff={diffFlows(before, after)} before={before} after={after} beforeLabel="v1" afterLabel="v2" />))
  unmount = () => { act(() => root.unmount()); host.remove() }

  return host
}

const latest = () => panes.slice(-2)
const press = (host: HTMLElement, label: string) => act(() => { host.querySelector(`button[aria-label="${label}"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })

describe("CompareCanvas side by side", () => {
  it("moves each pane when the other is panned or zoomed, also after switching away and back", async () => {
    const host = await mount()
    press(host, "Side by side")

    act(() => latest()[0]!.onViewport!({ x: 40, y: 10, zoom: 1.5 }))
    expect(latest().map(p => p.viewport)).toEqual([{ x: 40, y: 10, zoom: 1.5 }, { x: 40, y: 10, zoom: 1.5 }])

    act(() => latest()[1]!.onViewport!({ x: -5, y: 0, zoom: 0.5 }))
    expect(latest().map(p => p.viewport)).toEqual([{ x: -5, y: 0, zoom: 0.5 }, { x: -5, y: 0, zoom: 0.5 }])

    press(host, "Overlay")
    press(host, "Side by side")
    act(() => latest()[1]!.onViewport!({ x: 7, y: 7, zoom: 2 }))
    expect(latest().map(p => p.viewport)).toEqual([{ x: 7, y: 7, zoom: 2 }, { x: 7, y: 7, zoom: 2 }])
  })
})
