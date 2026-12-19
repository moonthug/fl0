import type { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { subtitle } from "./subtitle.ts"

type Node = Flow["nodes"][number]

const trigger = (fields: Record<string, unknown>) =>
  ({ id: "start", label: "Start", x: 0, y: 0, join: "any", type: "trigger", source: "adapter", config: {}, ...fields }) as unknown as Node

describe("subtitle", () => {
  it("gives a queue trigger its event and concurrency, 1 when left out", () => {
    expect(subtitle(trigger({ adapter: "itsaplan", event: "issue.queue", config: { project: "FL0" } }))).toBe("issue.queue · ×1")
    expect(subtitle(trigger({ adapter: "itsaplan", event: "issue.queue", config: { concurrency: "3" } }))).toBe("issue.queue · ×3")
  })

  it("gives other adapter triggers their event alone", () => {
    expect(subtitle(trigger({ adapter: "itsaplan", event: "issue.ready" }))).toBe("issue.ready")
  })

  it("gives nothing for manual triggers and other nodes", () => {
    expect(subtitle(trigger({ source: "manual" }))).toBeUndefined()
    expect(subtitle({ id: "a", label: "A", x: 0, y: 0, join: "all", type: "agent", skills: [] } as unknown as Node)).toBeUndefined()
  })
})

describe("an End's subtitle", () => {
  const end = (fields: Record<string, unknown>) => ({ id: "done", label: "Done", x: 0, y: 0, join: "any", type: "end", outcome: "succeeded", ...fields }) as unknown as Node

  it("is its reason alone when it has one, as its chip already says how it ended, else its outcome", () => {
    expect(subtitle(end({}))).toBe("succeeded")
    expect(subtitle(end({ outcome: "failed" }))).toBe("failed")
    expect(subtitle(end({ outcome: "failed", reason: "{{nodes.ci.output.stdout}}" }))).toBe("{{nodes.ci.output.stdout}}")
  })
})
