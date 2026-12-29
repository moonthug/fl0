import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { nodeAttempts, type NodeLog, type RunEventView } from "../lib/runLog.ts"
import { NodeLogView } from "./NodeLogView.tsx"

const text = (log: NodeLog) => renderToStaticMarkup(<NodeLogView log={log} />).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")

describe("NodeLogView", () => {
  it("shows the tokens an attempt used next to its cost", () => {
    const html = text({ status: { kind: "finished" }, costUsd: 1.5, tokens: { input: 1200, output: 340, cacheRead: 56000, cacheWrite: 7800 }, entries: [] })

    expect(html).toContain("$1.50")
    expect(html).toContain(`in ${(1200).toLocaleString()} · out 340 · cache read ${(56000).toLocaleString()} · cache write ${(7800).toLocaleString()}`)
  })

  it("shows a retried attempt's tokens, or — when its node.retrying had none", () => {
    const ev = (e: Record<string, unknown>, seq: number) => ({ runId: "r", seq, at: "2026-01-01T00:00:00Z", nodeId: "a", ...e }) as RunEventView
    const tokens = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }
    const [withTokens, without] = nodeAttempts([
      ev({ kind: "node.started" }, 1), ev({ kind: "node.retrying", reason: "boom", costUsd: 1, tokens }, 2),
      ev({ kind: "node.started" }, 3), ev({ kind: "node.retrying", reason: "boom", costUsd: 1 }, 4),
      ev({ kind: "node.started" }, 5),
    ], "a")

    expect(text(withTokens!)).toContain("in 1 · out 2 · cache read 3 · cache write 4")
    expect(text(without!)).toContain("tokens —")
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

describe("NodeLogView of a subflow with each", () => {
  it("lists each child Run once, at its latest status, with a link to its own Run", () => {
    const child = (index: number, runId: string, status: string) => ({ kind: "child", index, total: 2, runId, status }) as const
    const log = { status: { kind: "running" }, costUsd: 0, entries: [child(0, "c1", "running"), child(1, "c2", "running"), child(0, "c1", "failed")] } as unknown as NodeLog
    const html = renderToStaticMarkup(<NodeLogView log={log} />)

    expect(text(log)).toContain("item 1 of 2 failed")
    expect(text(log)).toContain("item 2 of 2 running")
    expect(text(log).match(/item 1 of 2/g)).toHaveLength(1)
    expect(html).toMatch(/href="[^"]*c1[^"]*"/)
    expect(html).toMatch(/href="[^"]*c2[^"]*"/)
  })
})
