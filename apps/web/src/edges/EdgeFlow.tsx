import { useReactFlowStoreApi } from "@xyflow/react"
import { useEffect, useMemo, useRef } from "react"
import type { Point } from "./bendPath.ts"
import { dotsAt, labelArea, trackOf, type Area } from "./dots.ts"

// Canvas pixels a second.
const SPEED = 16
// Dots just off the edge of the view are drawn too, so none pops in.
const MARGIN = 20

// One clock for every edge on the page, so a long Flow runs one animation, not one for each of its edges.
type Draw = (now: number) => void
const drawing = new Set<Draw>()
let frame = 0
function tick(now: number) {
  for (const draw of drawing) draw(now)
  frame = drawing.size ? requestAnimationFrame(tick) : 0
}
function everyFrame(draw: Draw): () => void {
  drawing.add(draw)
  if (!frame) frame = requestAnimationFrame(tick)

  return () => void drawing.delete(draw)
}

type Props = { line: readonly Point[]; label?: unknown; labelX: number; labelY: number; still?: boolean }

// Dots running along an edge from its source to its target. `still`, or a reader who asks for less motion, keeps them in place.
export function EdgeFlow({ line, label, labelX, labelY, still = false }: Props) {
  const path = useRef<SVGPathElement>(null)
  const { viewportStore } = useReactFlowStoreApi()
  const key = JSON.stringify(line)
  const track = useMemo(() => trackOf(line), [key])
  const words = useMemo(() => labelArea(label, labelX, labelY), [label, labelX, labelY])

  useEffect(() => {
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)")
    let last: string | undefined

    return everyFrame(now => {
      const { transform: [x, y, zoom], width, height } = viewportStore.getState()
      const view: Area = { x: (-x - MARGIN) / zoom, y: (-y - MARGIN) / zoom, width: (width + 2 * MARGIN) / zoom, height: (height + 2 * MARGIN) / zoom }
      const moved = still || calm?.matches ? 0 : (now / 1000) * SPEED
      const next = dotsAt(track, moved, view, words)
      if (next === last) return
      last = next
      path.current?.setAttribute("d", next)
    })
  }, [track, words, still, viewportStore])

  return <path ref={path} className="edge-flow" aria-hidden />
}
