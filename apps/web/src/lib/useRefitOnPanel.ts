import { useEffect, useRef } from "react"

// The Run panel takes a column from the canvas, so the Flow is fitted again when it opens or hides, but not when one Run follows another.
export function useRefitOnPanel(shown: boolean, fit: () => void) {
  const latest = useRef(fit)
  latest.current = fit
  const was = useRef(shown)

  useEffect(() => {
    if (was.current === shown) return

    // Two frames on, the canvas has its new width.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        was.current = shown
        latest.current()
      })
    })

    return () => cancelAnimationFrame(frame)
  }, [shown])
}
