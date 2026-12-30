import { describe, expect, it } from "vitest"
import { runOutcome } from "./run-outcome.ts"

const labels = new Map([["end-published", "Published"], ["end-approved", "Approved"], ["end-changes", "Changes asked for"]])

describe("runOutcome", () => {
  it("is the pull request a publish child opened", () => {
    expect(runOutcome({ status: "succeeded" }, { endNodeId: "end-published", pr: 199 }, labels)).toBe("PR #199")
  })

  it.each([["end-approved", "approved"], ["end-changes", "changes asked for"]])("is the End Node %s a review child reached, as %s", (endNodeId, text) => {
    expect(runOutcome({ status: "succeeded" }, { endNodeId }, labels)).toBe(text)
  })

  it.each(["failed", "stuck"])("is the reason, shortened, for a %s child", status => {
    expect(runOutcome({ status, reason: "Node build failed: the gates did not pass after three attempts at fixing them" }, {}, labels)).toBe("Node build failed: the gates did not pass…")
  })

  it("is the End Node's own reason over its label", () => {
    expect(runOutcome({ status: "succeeded" }, { endNodeId: "end-approved", endReason: "LGTM" }, labels)).toBe("LGTM")
  })

  it("is nothing when there's nothing useful to say", () => {
    expect(runOutcome({ status: "running" }, {}, labels)).toBeUndefined()
    expect(runOutcome({ status: "succeeded" }, { endNodeId: "gone" }, labels)).toBeUndefined()
  })
})
