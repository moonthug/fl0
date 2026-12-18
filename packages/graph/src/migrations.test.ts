import { describe, expect, it } from "vitest"
import { FLOW_FORMAT, MIGRATIONS, migrateFlow } from "./migrations.ts"
import { Flow } from "./schema.ts"
import { validateFlow } from "./validate.ts"

const at = { x: 0, y: 0 }

// A Flow as fl0 wrote it before formats: no `format`, a human node's one `channel`, and edges that say `on` instead of a port.
const formatOne = () => ({
  id: "old",
  name: "Old",
  version: 3,
  policy: { budgetUsd: 1 },
  nodes: [
    { id: "start", type: "trigger", label: "Go", source: "manual", ...at },
    { id: "ask", type: "human", label: "Ask", channel: "ui", question: "Ok?", timeoutMin: 5, ...at },
    { id: "ok", type: "decision", label: "Ok?", mode: "expr", expr: "nodes.ask.output = 'yes'", ...at },
    { id: "done", type: "end", label: "Done", ...at },
    { id: "late", type: "end", label: "Late", ...at },
  ],
  edges: [
    { id: "s-ask", from: "start", to: "ask", on: "success" },
    { id: "ask-ok", from: "ask", to: "ok" },
    { id: "ask-late", from: "ask", to: "late", on: "timeout" },
    { id: "ok-done", from: "ok", to: "done", when: "output = true" },
    { id: "ok-late", from: "ok", to: "late", when: "output = false" },
  ],
})

describe("FLOW_FORMAT", () => {
  it("is one more than the migrations there are, as each takes a Flow one format on from 1", () => {
    expect(FLOW_FORMAT).toBe(MIGRATIONS.length + 1)
    expect(FLOW_FORMAT).toBeGreaterThanOrEqual(2)
  })
})

describe("migrateFlow", () => {
  it("takes a format 1 Flow to a valid current one", () => {
    const migrated = migrateFlow(formatOne())
    if (!migrated.ok) throw new Error(migrated.message)

    expect(migrated.flow).toMatchObject({ format: FLOW_FORMAT, version: 3 })
    expect((migrated.flow as { nodes: unknown[] }).nodes[1]).toMatchObject({ channels: [{ type: "ui" }] })
    expect((migrated.flow as { nodes: unknown[] }).nodes[1]).not.toHaveProperty("channel")
    expect((migrated.flow as { edges: unknown[] }).edges).toEqual([
      { id: "s-ask", from: "start", to: "ask", port: "out" },
      { id: "ask-ok", from: "ask", to: "ok", port: "answered" },
      { id: "ask-late", from: "ask", to: "late", port: "timeout" },
      { id: "ok-done", from: "ok", to: "done", port: "yes" },
      { id: "ok-late", from: "ok", to: "late", port: "no" },
    ])

    const result = validateFlow(formatOne())
    expect(result).toMatchObject({ ok: true, flow: { format: FLOW_FORMAT } })
  })

  it("leaves the Flow it was given as it was", () => {
    const input = formatOne()
    migrateFlow(input)

    expect(input).toEqual(formatOne())
  })

  it("passes a current Flow through untouched", () => {
    const current = Flow.parse(formatOne())

    expect(current.format).toBe(FLOW_FORMAT)
    expect(migrateFlow(current)).toEqual({ ok: true, flow: current })
  })

  it("runs no migration a Flow's format says it is already past", () => {
    // Format 1 would read this edge's missing port as its source's default; a format 2 Flow is left for validation.
    const flow = { ...formatOne(), format: 2, nodes: formatOne().nodes.filter(n => n.type !== "human") }
    const migrated = migrateFlow(flow)

    expect(migrated.ok && (migrated.flow as typeof flow).edges[2]).toEqual({ id: "ask-late", from: "ask", to: "late", on: "timeout" })
  })

  it("refuses a Flow from a newer format, saying to update fl0", () => {
    const newer = { ...Flow.parse(formatOne()), format: FLOW_FORMAT + 1 }
    const message = `this Flow is in format ${FLOW_FORMAT + 1}, newer than this fl0 knows (${FLOW_FORMAT}): update fl0`

    expect(migrateFlow(newer)).toEqual({ ok: false, message })
    expect(validateFlow(newer)).toEqual({ ok: false, issues: [{ path: "format", message }] })
    expect(message).toMatch(/update fl0/)
  })

  it("leaves what is not a Flow, or has no usable format, for validation to report", () => {
    expect(migrateFlow("nope")).toEqual({ ok: true, flow: "nope" })
    expect(migrateFlow(null)).toEqual({ ok: true, flow: null })
    expect(migrateFlow({ ...formatOne(), format: "two" })).toEqual({ ok: true, flow: { ...formatOne(), format: "two" } })
    const invalid = validateFlow({ ...formatOne(), format: 0 })
    expect(!invalid.ok && invalid.issues.map(i => i.path)).toContain("format")
  })
})
