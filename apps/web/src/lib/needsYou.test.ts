import { describe, expect, it } from "vitest"
import { actionsFor, causeOf, findingsOf, pathOf, prOf } from "./needsYou.ts"

const labels = (cause: Parameters<typeof actionsFor>[0], pr: boolean) => {
  const { main, also } = actionsFor(cause, pr)

  return [main.label, ...also.map(a => a.label)]
}

describe("actionsFor", () => {
  it("fits the main action to the cause, as the table says", () => {
    expect(labels("out-of-tries", true)).toEqual(["Try again", "Open PR", "Dismiss"])
    expect(labels("budget", true)).toEqual(["Add to the budget", "Dismiss"])
    expect(labels("merge-conflict", true)).toEqual(["Open PR", "Retry", "Dismiss"])
    expect(labels("other", true)).toEqual(["Retry", "Dismiss"])
  })

  it("shows Open PR only when the Run has a pull request", () => {
    expect(labels("out-of-tries", false)).toEqual(["Try again", "Dismiss"])
    expect(labels("merge-conflict", false)).toEqual(["Retry", "Dismiss"])
  })

  it("fills the Retry form in for the cause", () => {
    expect(actionsFor("budget", false).main).toMatchObject({ kind: "retry", preset: "budget" })
    expect(actionsFor("out-of-tries", false).main).toMatchObject({ kind: "retry", preset: "out-of-tries" })
  })
})

describe("what went wrong, from a Run's events", () => {
  const ev = (e: Record<string, unknown>, seq: number) => ({ seq, at: "", runId: "r", ...e }) as never
  const events = [
    ev({ kind: "node.started", nodeId: "build" }, 1),
    ev({ kind: "node.finished", nodeId: "build", output: { pr: "https://github.com/acme/app/pull/7" } }, 2),
    ev({ kind: "node.started", nodeId: "review" }, 3),
    ev({ kind: "node.finished", nodeId: "review", output: { findings: ["old"] } }, 4),
    ev({ kind: "node.started", nodeId: "build" }, 5),
    ev({ kind: "node.started", nodeId: "review" }, 6),
    ev({ kind: "node.finished", nodeId: "review", output: { findings: ["name the test", "drop the log"] } }, 7),
  ]

  it("counts the rounds each Node had, in the order the Run first reached them", () => {
    expect(pathOf(events)).toEqual([{ nodeId: "build", rounds: 2 }, { nodeId: "review", rounds: 2 }])
  })

  it("finds the last review's findings, and none when there are none", () => {
    expect(findingsOf(events)).toEqual(["name the test", "drop the log"])
    expect(findingsOf(events.slice(0, 3))).toEqual([])
  })

  it("finds the Run's pull request", () => {
    expect(prOf(events)).toBe("https://github.com/acme/app/pull/7")
  })

  it("sorts the cause as the server does", () => {
    expect(causeOf({ retryable: true, spentEdge: "e" }, "Still a draft")).toBe("out-of-tries")
    expect(causeOf({ retryable: false, needs: "budget" }, "")).toBe("budget")
    expect(causeOf({ retryable: true }, "merge conflicts with main")).toBe("merge-conflict")
    expect(causeOf({ retryable: true }, "build: broke")).toBe("other")
  })
})
