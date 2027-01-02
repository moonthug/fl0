import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import type { Attempt, AttemptLogEntry } from "../../lib/attempts.ts"
import { partsOf } from "../NodePanel.tsx"
import { ProcessPart } from "./ProcessPart.tsx"

const at = "2027-01-01T10:00:00Z"
const child = (index: number, runId: string, status: "running" | "succeeded" | "failed" | "stopped"): AttemptLogEntry => ({ at, kind: "child", index, total: 2, runId, status })
const draw = (entries: AttemptLogEntry[], outcome: Attempt["outcome"]["kind"]) => {
  const attempt: Attempt = { attempt: 1, startedAt: at, log: { entries }, outcome: { kind: outcome } }
  return renderToStaticMarkup(<ProcessPart nodeId="each" attempt={attempt} entries={entries} hasMore={false} onLoadMore={async () => {}} onRetry={async () => {}} following={false} parts={partsOf("subflow")} />)
}
const rows = (html: string) => [...html.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(m => m[1]!)
const text = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()

it("draws each child Run of a finished Run as one row with its item, status and a link to it, never a blank row", () => {
  const html = draw([child(0, "r0", "running"), child(1, "r1", "running"), child(0, "r0", "succeeded"), child(1, "r1", "failed")], "failed")
  const drawn = rows(html)
  expect(drawn.map(text)).toEqual(["+0.0s ↳ item 1 of 2 succeeded Open its Run →", "+0.0s ↳ item 2 of 2 failed Open its Run →"].map(t => expect.stringContaining(t.split(" ").slice(2).join(" "))))
  expect(drawn.map(r => /href="([^"]+)"/.exec(r)?.[1])).toEqual(["/runs/r0", "/runs/r1"].map(p => expect.stringContaining(p.split("/").at(-1)!)))
})
