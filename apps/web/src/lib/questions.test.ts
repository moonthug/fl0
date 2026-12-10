import { describe, expect, it } from "vitest"
import { pendingQuestions } from "./questions.ts"

const waiting = (runId: string, nodeId: string, question = "Ship it?") => ({ kind: "node.waiting", runId, nodeId, until: "2026-12-10T14:00:00.000Z", question })

describe("pendingQuestions", () => {
  it("lists each node whose last event is node.waiting, with its question", () => {
    expect(pendingQuestions({ r1: [{ kind: "node.started", runId: "r1", nodeId: "ask" }, waiting("r1", "ask")] })).toEqual([
      { runId: "r1", nodeId: "ask", question: "Ship it?", until: "2026-12-10T14:00:00.000Z" },
    ])
  })

  it("drops a question once it is answered, timed out, or its run has finished", () => {
    expect(pendingQuestions({
      a: [waiting("a", "ask"), { kind: "node.answered", runId: "a", nodeId: "ask" }],
      t: [waiting("t", "ask"), { kind: "node.timed-out", runId: "t", nodeId: "ask" }],
      f: [waiting("f", "ask"), { kind: "run.finished", runId: "f" }],
    })).toEqual([])
  })
})
