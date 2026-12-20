// @vitest-environment happy-dom
import { act, memo } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it } from "vitest"
import { FAR_BELOW, useZoomBand, zoomBand } from "./zoom.ts"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe("the zoom band", () => {
  it("is far below 45% and near from it", () => {
    expect(FAR_BELOW).toBe(0.45)
    expect(zoomBand(0.3)).toBe("far")
    expect(zoomBand(0.44)).toBe("far")
    expect(zoomBand(0.45)).toBe("near")
    expect(zoomBand(0.46)).toBe("near")
  })
})

describe("useZoomBand", () => {
  it("sets data-zoom on the canvas without re-rendering it or its Nodes", async () => {
    let renders = 0
    let canvasRenders = 0
    const Node = memo(() => { renders++; return null })
    let zoom!: ReturnType<typeof useZoomBand>
    function Canvas() {
      canvasRenders++
      zoom = useZoomBand()
      return <div ref={zoom.ref}><Node /></div>
    }
    const host = document.createElement("div")
    await act(async () => createRoot(host).render(<Canvas />))
    const root = host.firstElementChild as HTMLElement
    expect([renders, canvasRenders]).toEqual([1, 1])

    await act(async () => zoom.onInit({ getViewport: () => ({ zoom: 1 }) }))
    expect(root.dataset.zoom).toBe("near")
    for (const z of [0.6, 0.46, 0.44, 0.3]) await act(async () => zoom.onMove(null, { zoom: z }))
    expect(root.dataset.zoom).toBe("far")
    await act(async () => zoom.onMove(null, { zoom: 0.45 }))
    expect(root.dataset.zoom).toBe("near")
    expect([renders, canvasRenders]).toEqual([1, 1])
  })
})
