import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { Engine } from "./engine.ts"
import { MemoryEventLog } from "./events.ts"
import { basicExecutors } from "./executors/basic.ts"
import { SharedFolder } from "./workspaces.ts"

const at = { x: 0, y: 0 }
type Case = { id: string; when: string }

// start → work → verdict, whose `retry` goes back to work and whose every other way out has an End of its own.
async function run(cases: Case[], trigger: object, limits: Record<string, number> = {}) {
  const ends = [...cases.map(c => c.id), "otherwise"].filter(id => !limits[id])
  const flow = Flow.parse({
    id: "test", name: "Test", version: 1, policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
      { id: "work", type: "script", label: "Work", cmd: ["node", "-e", "0"], ...at },
      { id: "verdict", type: "decision", label: "Verdict", mode: "switch", cases, ...at },
      ...ends.map(id => ({ id: `end-${id}`, type: "end", label: id, ...at })),
    ],
    edges: [
      { id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } },
      { id: "w-v", from: { node: "work", port: "out" }, to: { node: "verdict", port: "in" } },
      ...ends.map(id => ({ id: `to-${id}`, from: { node: "verdict", port: id }, to: { node: `end-${id}`, port: "in" } })),
      ...Object.entries(limits).map(([id, maxTraversals]) => ({ id: `back-${id}`, from: { node: "verdict", port: id }, to: { node: "work", port: "in" }, maxTraversals })),
    ],
  })
  const log = new MemoryEventLog()
  const engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-switch-"))) })
  const runId = engine.start(flow, trigger)
  const { status } = await engine.run(runId)
  const events = log.read(runId)

  return {
    status,
    work: events.filter(e => e.kind === "node.started" && e.nodeId === "work").length,
    choices: events.flatMap(e => (e.kind === "node.finished" && e.nodeId === "verdict" ? [(e.output as { choice: string }).choice] : [])),
    ends: events.flatMap(e => (e.kind === "node.started" && e.nodeId.startsWith("end-") ? [e.nodeId] : [])),
  }
}

describe("a switch decision", () => {
  const cases = [{ id: "good", when: "trigger.ok" }, { id: "fine", when: "trigger.ok or trigger.fine" }]

  it("takes only the first case that holds", async () => {
    expect(await run(cases, { ok: true })).toMatchObject({ status: "succeeded", choices: ["good"], ends: ["end-good"] })
    expect(await run(cases, { fine: true })).toMatchObject({ choices: ["fine"], ends: ["end-fine"] })
  })

  it("takes otherwise when none holds, reading an empty list as false", async () => {
    expect(await run([{ id: "some", when: "trigger.list" }], { list: [] })).toMatchObject({ choices: ["otherwise"], ends: ["end-otherwise"] })
  })

  it("passes over a case whose edge has reached its limit, so the run isn't stuck", async () => {
    expect(await run([{ id: "retry", when: "true" }], {}, { retry: 2 })).toEqual({ status: "succeeded", work: 3, choices: ["retry", "retry", "otherwise"], ends: ["end-otherwise"] })
  })

  it("gives each case its own tries, and moves to the next that holds", async () => {
    const both = [{ id: "tests", when: "true" }, { id: "review", when: "true" }]

    expect(await run(both, {}, { tests: 1, review: 2 })).toMatchObject({ choices: ["tests", "review", "review", "otherwise"], work: 4 })
  })
})
