// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useRefitOnPanel } from "./useRefitOnPanel.ts"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fit = vi.fn()
// As App uses it: shown is whether there is a Run, and fit is new on every render.
function Probe({ runId }: { runId?: string }) {
  useRefitOnPanel(Boolean(runId), () => fit())
  return null
}

let unmount = () => {}
let show: (runId?: string) => void

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] })
  fit.mockClear()
  const root = createRoot(document.createElement("div"))
  show = runId => act(() => root.render(<Probe runId={runId} />))
  unmount = () => act(() => root.unmount())
})
afterEach(() => {
  unmount()
  vi.useRealTimers()
})

const frames = () => vi.advanceTimersByTime(100)

describe("useRefitOnPanel", () => {
  it("fits the Flow again when the panel opens and when it hides, but not at the start", () => {
    show()
    frames()
    expect(fit).not.toHaveBeenCalled()

    show("run-1")
    frames()
    expect(fit).toHaveBeenCalledTimes(1)

    show()
    frames()
    expect(fit).toHaveBeenCalledTimes(2)
  })

  it("keeps the pan and zoom when one Run follows another", () => {
    show()
    show("run-1")
    frames()
    fit.mockClear()

    show("run-2")
    frames()
    expect(fit).not.toHaveBeenCalled()
  })

  it("keeps them too when the panel goes for less than a frame between two Runs", () => {
    show()
    show("run-1")
    frames()
    fit.mockClear()

    show()
    show("run-2")
    frames()
    expect(fit).not.toHaveBeenCalled()
  })
})
