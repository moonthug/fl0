// @vitest-environment happy-dom
import { act, useRef } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { LINGER_MS, useHovered } from "./useHovered.ts"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let seen: ReturnType<typeof useHovered>

function Probe() {
  const ref = useRef<HTMLDivElement>(null)
  seen = useHovered(ref)

  return <div ref={ref} />
}

describe("useHovered", () => {
  let host: HTMLElement
  let unmount = () => {}

  const over = (selector: string) => act(() => void host.querySelector(selector)!.dispatchEvent(new Event("pointerover", { bubbles: true })))
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

  beforeEach(() => {
    vi.useFakeTimers()
    host = document.createElement("div")
    const root = createRoot(host)
    act(() => root.render(
      <div className="react-flow">
        <i className="pane" />
        <div className="react-flow__edge" data-id="a-b"><i className="line" /></div>
        <div className="react-flow__node" data-id="a"><i className="card" /></div>
        <button data-keeps-hover />
        <Probe />
      </div>,
    ))
    unmount = () => act(() => root.unmount())
  })
  afterEach(() => {
    unmount()
    vi.useRealTimers()
  })

  it("is the edge or Node pointed at, and nothing to start with", () => {
    expect(seen[0]).toBeUndefined()
    over(".line")
    expect(seen[0]).toEqual({ kind: "edge", id: "a-b" })
    over(".card")
    expect(seen[0]).toEqual({ kind: "node", id: "a" })
  })

  it("lingers after the pointer leaves, then goes", () => {
    over(".line")
    over(".pane")
    wait(LINGER_MS - 1)
    expect(seen[0]).toEqual({ kind: "edge", id: "a-b" })
    wait(1)
    expect(seen[0]).toBeUndefined()
  })

  it("stays for as long as the name it brought up is pointed at", () => {
    over(".line")
    over(".pane")
    over("button")
    wait(LINGER_MS * 10)
    expect(seen[0]).toEqual({ kind: "edge", id: "a-b" })
    over(".pane")
    wait(LINGER_MS)
    expect(seen[0]).toBeUndefined()
  })

  it("goes at once when cleared", () => {
    over(".line")
    act(() => seen[1]())
    expect(seen[0]).toBeUndefined()
  })
})
