import { useCallback, useRef } from "react"

// Below this zoom a Node's text is under 6px, so the canvas draws silhouettes instead.
export const FAR_BELOW = 0.45

export type ZoomBand = "far" | "near"

export const zoomBand = (zoom: number): ZoomBand => (zoom < FAR_BELOW ? "far" : "near")

type Viewport = { zoom: number }

// Writes data-zoom on the canvas root straight to the DOM, so a zoom step re-renders nothing; app.css does the switch.
export function useZoomBand() {
  const ref = useRef<HTMLDivElement>(null)
  const set = useCallback((zoom: number) => {
    const el = ref.current
    const band = zoomBand(zoom)
    if (el && el.dataset.zoom !== band) el.dataset.zoom = band
  }, [])
  const onInit = useCallback((instance: { getViewport: () => Viewport }) => set(instance.getViewport().zoom), [set])
  const onMove = useCallback((_: unknown, viewport: Viewport) => set(viewport.zoom), [set])

  return { ref, onInit, onMove }
}
