import { tmpdir } from "node:os"
import { COMMAND_OUTPUT } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { decisionExecutor, scriptExecutor } from "./basic.ts"
import { runCommand } from "./command.ts"

const ctx = { runId: "r1", data: { run: { id: "r1" }, trigger: {}, nodes: {} }, workspace: tmpdir(), policy: { budgetUsd: 1, guard: [], protect: [] }, remainingUsd: 1 }

describe("runCommand", () => {
  // The canvas suggests {{nodes.<script>.output.…}} from COMMAND_OUTPUT, so it must name exactly what a command returns.
  it("returns the fields COMMAND_OUTPUT declares", async () => {
    const output = await runCommand(["node", "-e", "console.log('hi')"], 10, ctx, new AbortController().signal)

    expect(Object.keys(output).sort()).toEqual(Object.keys(COMMAND_OUTPUT.properties as object).sort())
  })
})

describe("scriptExecutor", () => {
  it("fails with the script kind, for a failure edge to route on", async () => {
    const node = { id: "s", type: "script" as const, label: "S", cmd: ["node", "-e", "process.exit(3)"], timeoutSec: 10, join: "any" as const, x: 0, y: 0 }

    expect(await scriptExecutor.run(node, ctx, new AbortController().signal)).toMatchObject({ kind: "failed", cause: "script", reason: expect.stringMatching(/^exited 3/) })
  })
})

describe("decisionExecutor", () => {
  it("names its own kind when it can't decide", async () => {
    const node = { id: "d", type: "decision" as const, label: "D", mode: "judge" as const, join: "any" as const, x: 0, y: 0 }

    expect(await decisionExecutor.run(node, ctx, new AbortController().signal)).toMatchObject({ kind: "failed", cause: "decision" })
  })
})
