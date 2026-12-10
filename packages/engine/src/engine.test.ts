import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Flow } from "@fl0/graph"
import { beforeEach, describe, expect, it } from "vitest"
import { Engine } from "./engine.ts"
import { MemoryEventLog } from "./events.ts"
import { basicExecutors } from "./executors/basic.ts"
import { SharedFolder } from "./workspaces.ts"

const node = (cmd: string) => ["node", "-e", cmd]
const at = { x: 0, y: 0 }

// Exits 1 until it has been called `passOn` times; the count lives in a file in the workspace.
const flaky = (passOn: number) =>
  node(`const f='count';const fs=require('fs');const n=(fs.existsSync(f)?+fs.readFileSync(f,'utf8'):0)+1;fs.writeFileSync(f,String(n));process.exit(n>=${passOn}?0:1)`)

function flow(nodes: unknown[], edges: unknown[], budgetUsd = 5) {
  return Flow.parse({ id: "test", name: "Test", version: 1, policy: { budgetUsd }, nodes, edges })
}

function retryFlow(passOn: number, maxTraversals: number) {
  return flow(
    [
      { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
      { id: "work", type: "script", label: "Work", cmd: node("0"), ...at },
      { id: "gate", type: "gate", label: "Gate", cmd: flaky(passOn), ...at },
      { id: "done", type: "script", label: "Done", cmd: node("console.log('done')"), ...at },
    ],
    [
      { id: "s-w", from: "start", to: "work" },
      { id: "w-g", from: "work", to: "gate" },
      { id: "g-fail", from: "gate", to: "work", when: "output.exitCode != 0", maxTraversals },
      { id: "g-pass", from: "gate", to: "done", when: "output.exitCode = 0" },
    ],
  )
}

describe("Engine", () => {
  let workspace: string
  let log: MemoryEventLog
  let engine: Engine

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), "fl0-engine-"))
    log = new MemoryEventLog()
    engine = new Engine({ log, executors: basicExecutors, workspaces: new SharedFolder(workspace) })
  })

  const path = (runId: string) =>
    log.read(runId).flatMap(e => (e.kind === "node.started" ? [e.nodeId] : []))

  it("takes the branch whose condition holds", async () => {
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "big", type: "decision", label: "Big?", mode: "expr", expr: "trigger.size > 10", ...at },
        { id: "yes", type: "script", label: "Yes", cmd: node("0"), ...at },
        { id: "no", type: "script", label: "No", cmd: node("0"), ...at },
      ],
      [
        { id: "s-b", from: "start", to: "big" },
        { id: "b-yes", from: "big", to: "yes", when: "output = true" },
        { id: "b-no", from: "big", to: "no", when: "output = false" },
      ],
    )
    const runId = engine.start(f, { size: 3 })

    expect(await engine.run(runId)).toEqual({ status: "succeeded", reason: undefined })
    expect(path(runId)).toEqual(["start", "big", "no"])
  })

  it("loops back on a failing gate until it passes", async () => {
    const runId = engine.start(retryFlow(3, 3), {})

    expect((await engine.run(runId)).status).toBe("succeeded")
    expect(path(runId)).toEqual(["start", "work", "gate", "work", "gate", "work", "gate", "done"])
  })

  it("is stuck when a loop edge reaches its limit", async () => {
    const runId = engine.start(retryFlow(99, 2), {})
    const outcome = await engine.run(runId)

    expect(outcome).toEqual({ status: "stuck", reason: "g-fail reached its limit of 2" })
    expect(path(runId).filter(id => id === "gate")).toHaveLength(3)
  })

  it("renders templates into command arguments", async () => {
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "write", type: "script", label: "Write", cmd: node("require('fs').writeFileSync('out', process.argv[1])").concat("{{trigger.issue.key}}"), ...at },
      ],
      [{ id: "s-w", from: "start", to: "write" }],
    )
    const runId = engine.start(f, { issue: { key: "FL0-7" } })
    await engine.run(runId)

    expect(readFileSync(join(workspace, "out"), "utf8")).toBe("FL0-7")
  })

  it("fails the run when a script exits non-zero", async () => {
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "boom", type: "script", label: "Boom", cmd: node("console.error('nope');process.exit(2)"), ...at },
      ],
      [{ id: "s-b", from: "start", to: "boom" }],
    )
    const outcome = await engine.run(engine.start(f, {}))

    expect(outcome.status).toBe("failed")
    expect(outcome.reason).toContain("boom: exited 2")
  })

  it("waits for every input on an all-join", async () => {
    writeFileSync(join(workspace, "seen"), "")
    const mark = (id: string) => node(`require('fs').appendFileSync('seen','${id} ')`)
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "a", type: "script", label: "A", cmd: mark("a"), ...at },
        { id: "b", type: "script", label: "B", cmd: mark("b"), ...at },
        { id: "join", type: "script", label: "Join", cmd: mark("join"), join: "all", ...at },
      ],
      [
        { id: "s-a", from: "start", to: "a" },
        { id: "s-b", from: "start", to: "b" },
        { id: "a-j", from: "a", to: "join" },
        { id: "b-j", from: "b", to: "join" },
      ],
    )
    await engine.run(engine.start(f, {}))

    expect(readFileSync(join(workspace, "seen"), "utf8").trim()).toBe("a b join")
  })

  it("stops before a node once the run budget is spent", async () => {
    const costly = { run: async () => ({ kind: "finished" as const, output: null, costUsd: 3 }) }
    engine = new Engine({ log, executors: { ...basicExecutors, script: costly }, workspaces: new SharedFolder(workspace) })
    const f = flow(
      [
        { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
        { id: "one", type: "script", label: "One", cmd: node("0"), ...at },
        { id: "two", type: "script", label: "Two", cmd: node("0"), ...at },
      ],
      [
        { id: "s-1", from: "start", to: "one" },
        { id: "one-two", from: "one", to: "two" },
      ],
      2,
    )
    const runId = engine.start(f, {})

    expect(await engine.run(runId)).toEqual({ status: "stopped", reason: "run budget of $2 spent" })
    expect(path(runId)).toEqual(["start", "one"])
  })
})
