import { execFileSync } from "node:child_process"
import { describe, expect, it } from "vitest"

describe("tests' git", () => {
  it("reads no global or system config, so a person's settings can't change a test", () => {
    const scopes = execFileSync("git", ["config", "--list", "--show-scope"], { cwd: "/", encoding: "utf8" })
      .split("\n").filter(Boolean).map(line => line.split("\t")[0])
    expect(scopes.filter(s => s === "global" || s === "system")).toEqual([])
  })
})
