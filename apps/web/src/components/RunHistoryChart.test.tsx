import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import type { RunPoint } from "../lib/runHistory.ts"
import { RunHistoryChart } from "./RunHistoryChart.tsx"

const point = (id: string, over: Partial<RunPoint> = {}): RunPoint => ({
  id, status: "succeeded", startedAt: "2026-12-17T09:00:00Z", durationMs: 192_000, costUsd: 0.42, ...over,
})

const text = (points: RunPoint[]) => renderToStaticMarkup(<RunHistoryChart points={points} />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")

it("names the four outcomes, and heads each chart with its largest figure", () => {
  const shown = text([point("a"), point("b", { costUsd: 1.5, durationMs: 61_000 })])

  expect(shown).toContain("succeeded failed stuck stopped")
  expect(shown).toContain("Cost up to $1.50")
  expect(shown).toContain("Duration up to 3m 12s")
  expect(shown).toContain("2 runs")
})

it("counts a single Run", () => {
  expect(text([point("a")])).toContain("1 run ")
})
