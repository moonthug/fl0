import type ApexCharts from "apexcharts"
import type { ApexOptions } from "apexcharts"
import { useEffect, useRef } from "react"

type Props = {
  // Made once per change of data, with useMemo: a new object redraws the chart.
  options: ApexOptions
  height: number
  // What the chart shows, for those who can't see it.
  label: string
  className?: string
  // Its points can be reached by keyboard, so it isn't announced as one picture.
  interactive?: boolean
}

// An ApexCharts chart that lives as long as the component, redrawn when its options change.
export function Chart({ options, height, label, className, interactive }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const chart = useRef<Promise<ApexCharts | undefined>>(undefined)
  const latest = useRef(options)
  latest.current = options

  useEffect(() => {
    let live = true
    const made = import("../lib/apex.ts").then(async ({ default: Apex }) => {
      if (!live || !host.current) return undefined
      const drawn = new Apex(host.current, latest.current)
      await drawn.render()

      return drawn
    })
    // A chart that can't draw leaves its space empty; the figures around it still say the same.
    chart.current = made.catch(() => undefined)

    return () => {
      live = false
      void chart.current?.then(c => c?.destroy())
    }
  }, [])

  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    void chart.current?.then(c => c?.updateOptions(options, false, false))
  }, [options])

  return <div ref={host} role={interactive ? "group" : "img"} aria-label={label} className={className} style={{ height }} />
}
