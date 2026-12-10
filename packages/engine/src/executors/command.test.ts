import { tmpdir } from "node:os"
import { COMMAND_OUTPUT } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { runCommand } from "./command.ts"

describe("runCommand", () => {
  // The canvas suggests {{nodes.<script>.output.…}} from COMMAND_OUTPUT, so it must name exactly what a command returns.
  it("returns the fields COMMAND_OUTPUT declares", async () => {
    const ctx = { runId: "r1", data: { run: { id: "r1" }, trigger: {}, nodes: {} }, workspace: tmpdir(), policy: { budgetUsd: 1, guard: [], protect: [] }, remainingUsd: 1 }
    const output = await runCommand(["node", "-e", "console.log('hi')"], 10, ctx, new AbortController().signal)

    expect(Object.keys(output).sort()).toEqual(Object.keys(COMMAND_OUTPUT.properties as object).sort())
  })
})
