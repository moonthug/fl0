import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import type { RowLine } from "../lib/rounds.ts"
import { NodeRow, RowHeadings } from "./LogRows.tsx"

const line: RowLine = { nodeId: "build", label: "Build", type: "agent", state: "finished", costUsd: 0, attempts: 1 }

// What each named column of the row holds.
function cells(node: Partial<RowLine>): Record<string, string> {
  const html = renderToStaticMarkup(<NodeRow runId="r" node={{ ...line, ...node }} picked={false} />)

  return Object.fromEntries([...html.matchAll(/data-cell="(\w+)"[^>]*>([^<]*)</g)].map(m => [m[1]!, m[2]!]))
}

it("gives time taken, cost and exit a column each", () => {
  expect(cells({ durationMs: 45_000, costUsd: 0.44, port: "yes" })).toEqual({ took: "45s", cost: "$0.44", tries: "", exit: "yes", note: "" })
})

it("leaves a column blank when there is nothing to say", () => {
  expect(cells({})).toEqual({ took: "", cost: "", tries: "", exit: "", note: "" })
})

it("lines the headings up with the rows", () => {
  const columns = (html: string) => /grid-cols-\[[^\]]+\]/.exec(html)?.[0]

  expect(columns(renderToStaticMarkup(<RowHeadings />))).toBe(columns(renderToStaticMarkup(<NodeRow runId="r" node={line} picked={false} />)))
})
