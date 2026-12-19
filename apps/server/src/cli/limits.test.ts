import { describe, expect, it } from "vitest"
import { runArgs } from "./limits.ts"

describe("runArgs", () => {
  it("gives fl0 run's arguments back with every limit option, each repeated one once per use", () => {
    expect(runArgs("fl0-ticket-to-pr", ["issue.key=FL0-1"], { budget: "40", nodeBudget: ["build=8", "review=2"], attempts: ["build=5", "check=3"] })).toEqual([
      "fl0-ticket-to-pr", "--budget", "40", "--node-budget", "build=8", "--node-budget", "review=2", "--attempts", "build=5", "--attempts", "check=3", "issue.key=FL0-1",
    ])
  })

  it("gives just the Flow and its pairs without options", () => {
    expect(runArgs("t", ["a=b"], {})).toEqual(["t", "a=b"])
  })

  it("puts pairs after -- when one starts with -, as fl0 run needs them", () => {
    expect(runArgs("t", ["a=b", "--x=1"], { budget: "3" })).toEqual(["t", "--budget", "3", "--", "a=b", "--x=1"])
  })
})
