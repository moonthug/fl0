import { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { limitsProblems, offProblems } from "./limits-problems.ts"

const at = { x: 0, y: 0 }
const ticketToPr = Flow.parse({
  id: "ticket-to-pr", name: "Ticket to PR", version: 1, policy: { budgetUsd: 10 },
  nodes: [
    { type: "trigger", id: "start", label: "Start", source: "manual", ...at },
    { type: "agent", id: "build", label: "Build", prompt: "go", output: { type: "object" }, ...at },
    { type: "script", id: "check", label: "Check", cmd: ["true"], ...at },
  ],
  edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "build", port: "in" } }, { id: "b-c", from: { node: "build", port: "out" }, to: { node: "check", port: "in" } }],
})

describe("fl0.yaml limits against the Flows folder", () => {
  it("finds nothing wrong with limits every Flow and Node can take", () => {
    expect(limitsProblems({ "ticket-to-pr": { budgetUsd: 40, nodes: { build: { budgetUsd: 8, maxAttempts: 5 } } } }, [ticketToPr], "flows")).toEqual([])
  })

  it("names a Flow that isn't in the folder", () => {
    expect(limitsProblems({ "bug-fix": { budgetUsd: 40 } }, [ticketToPr], "flows")).toEqual([{ path: "limits.bug-fix", message: "no Flow bug-fix in flows" }])
  })

  it("names a Node the Flow doesn't have", () => {
    expect(limitsProblems({ "ticket-to-pr": { nodes: { deploy: { maxAttempts: 2 } } } }, [ticketToPr], "flows")).toEqual([{ path: "limits.ticket-to-pr.nodes.deploy", message: "ticket-to-pr has no Node deploy" }])
  })

  it("names a budget on a Node that isn't an agent", () => {
    expect(limitsProblems({ "ticket-to-pr": { nodes: { check: { budgetUsd: 2 } } } }, [ticketToPr], "flows")).toEqual([{ path: "limits.ticket-to-pr.nodes.check.budgetUsd", message: "check is a script node, and only an agent node has a budget" }])
  })

  it("names attempts on a Node that has no retry", () => {
    expect(limitsProblems({ "ticket-to-pr": { nodes: { start: { maxAttempts: 2 } } } }, [ticketToPr], "flows")).toEqual([{ path: "limits.ticket-to-pr.nodes.start.maxAttempts", message: "start is a trigger node, which has no retry" }])
  })
})

describe("fl0.yaml flows.off against the Flows folder", () => {
  it("names each id that isn't a Flow, so a typo doesn't leave a Flow on without a word", () => {
    expect(offProblems(["ticket-to-pr", "ticket-to-p"], [ticketToPr], "flows")).toEqual([{ path: "flows.off", message: "no Flow ticket-to-p in flows" }])
  })
})
