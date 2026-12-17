// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { RunEventView } from "../lib/runLog.ts"
import { overlayOf } from "../lib/runOverlay.ts"
import { RunPanel } from "./RunPanel.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const started = (n: number) => Array.from({ length: n }, (_, i) => ({ runId: "r1", seq: i, at: "2026-12-17T10:00:00.000Z", kind: "node.started", nodeId: `n${i}` }) as RunEventView)

let unmount = () => {}
afterEach(() => { unmount(); vi.restoreAllMocks() })

describe("RunPanel as the Run goes on", () => {
  it("scrolls the newest step into view each time one is added", () => {
    const scrolled: string[] = []
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { scrolled.push(this.textContent ?? "") })
    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    const render = (n: number) => act(() => root.render(<RunPanel overlay={overlayOf("r1", started(n))} labelOf={id => id} now={0} />))

    render(3)
    render(4)
    render(4)

    expect(scrolled).toEqual(["n2", "n3"])
  })

  it("picks a row's Node when the row is clicked", () => {
    const picked: string[] = []
    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    unmount = () => { act(() => root.unmount()); host.remove() }
    act(() => root.render(<RunPanel overlay={overlayOf("r1", started(3))} labelOf={id => id} now={0} onPick={id => picked.push(id)} />))

    act(() => host.querySelectorAll<HTMLButtonElement>("li.step button")[1]!.click())

    expect(picked).toEqual(["n1"])
  })
})
