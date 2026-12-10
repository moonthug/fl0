import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { RunAnswers } from "./run-answers.ts"

describe("RunAnswers", () => {
  it("hands each posted answer to one taker, once, in order", () => {
    const db = openDb(":memory:")
    const mine = new RunAnswers(db)
    const theirs = new RunAnswers(db)
    mine.post("r1", "ask", "yes")
    mine.post("r1", "other", "no")
    mine.post("r2", "ask", "maybe")

    expect(theirs.take("r1")).toEqual([{ nodeId: "ask", answer: "yes" }, { nodeId: "other", answer: "no" }])
    expect(mine.take("r1")).toEqual([])
    expect(mine.take("r2")).toEqual([{ nodeId: "ask", answer: "maybe" }])
  })
})
