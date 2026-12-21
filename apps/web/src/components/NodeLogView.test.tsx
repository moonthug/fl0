import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { NodeLog } from "../lib/runLog.ts"
import { NodeLogView } from "./NodeLogView.tsx"

const text = (log: NodeLog) => renderToStaticMarkup(<NodeLogView log={log} />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")

describe("NodeLogView", () => {
  it("shows the tokens an attempt used next to its cost", () => {
    const html = text({ status: { kind: "finished" }, costUsd: 1.5, tokens: { input: 1200, output: 340, cacheRead: 56000, cacheWrite: 7800 }, entries: [] })

    expect(html).toContain("$1.50")
    expect(html).toContain(`in ${(1200).toLocaleString()} · out 340 · cache read ${(56000).toLocaleString()} · cache write ${(7800).toLocaleString()}`)
  })

  it("shows the tokens of an attempt waiting to retry", () => {
    const html = text({ status: { kind: "waiting", until: "2026-01-01T00:00:00Z" }, costUsd: 1, tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, entries: [] })

    expect(html).toContain("in 1 · out 2 · cache read 3 · cache write 4")
  })

  it("shows — for an ended attempt that recorded no tokens, never 0", () => {
    for (const status of [{ kind: "finished" }, { kind: "failed", reason: "boom" }] as const) {
      const html = text({ status, costUsd: 1, entries: [] })

      expect(html).toContain("tokens —")
      expect(html).not.toMatch(/\bin 0\b|cache read 0/)
    }
  })

  it("shows nothing about tokens while the attempt is running", () => {
    expect(text({ status: { kind: "running" }, costUsd: 0, entries: [] })).not.toContain("tokens")
  })
})
