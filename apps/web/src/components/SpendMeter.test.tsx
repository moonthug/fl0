import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { SpendMeter } from "./SpendMeter.tsx"

const meter = (spentUsd: number, limitUsd: number, flowUsd?: number) => renderToStaticMarkup(<SpendMeter spentUsd={spentUsd} limitUsd={limitUsd} flowUsd={flowUsd} size="panel" />)
const fill = (html: string) => html.match(/data-fill="[^"]*"[^>]*style="width:([^"]*)"/)?.[1] ?? html.match(/style="width:([^"]*)"[^>]*data-fill/)?.[1]

describe("SpendMeter", () => {
  it("fills to what is spent over the limit in force", () => {
    expect(fill(meter(11.2, 25))).toBe("44.8%")
  })

  it("fills no further than full when the Run has overspent", () => {
    expect(fill(meter(30, 25))).toBe("100%")
  })

  it("turns the error colour from 90%", () => {
    expect(meter(22.5, 25)).toContain("bg-error")
    expect(meter(22.25, 25)).not.toContain("bg-error")
  })

  it("marks the Flow's own value only when the limit differs from it", () => {
    expect(meter(11.2, 25, 13)).toContain('aria-label="the Flow&#x27;s own $13"')
    expect(meter(11.2, 25, 25)).not.toContain("Flow&#x27;s own")
    expect(meter(11.2, 25)).not.toContain("Flow&#x27;s own")
  })
})
