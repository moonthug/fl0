import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { RunAnswers } from "./run-answers.ts"
import { runAnswers } from "./schema.ts"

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

  it("gives back the wait an answer was posted for, and none for a row without one", () => {
    const answers = new RunAnswers(openDb(":memory:"))
    answers.post("r1", "ask", "yes", 7)
    answers.post("r1", "ask", "no")

    expect(answers.take("r1")).toEqual([{ nodeId: "ask", answer: "yes", wait: 7 }, { nodeId: "ask", answer: "no" }])
  })

  it("gives back a form's object and a string as posted, and reads a plain-text row from before", () => {
    const db = openDb(":memory:")
    const answers = new RunAnswers(db)
    answers.post("r1", "form", { env: "prod", note: "x" })
    answers.post("r1", "text", "{not json")
    answers.post("r1", "quoted", '"yes"')
    db.insert(runAnswers).values({ runId: "r1", nodeId: "old", answer: "yes", at: new Date().toISOString() }).run()
    db.insert(runAnswers).values({ runId: "r1", nodeId: "number", answer: "42", at: new Date().toISOString() }).run()

    expect(answers.take("r1")).toEqual([
      { nodeId: "form", answer: { env: "prod", note: "x" } },
      { nodeId: "text", answer: "{not json" },
      { nodeId: "quoted", answer: '"yes"' },
      { nodeId: "old", answer: "yes" },
      { nodeId: "number", answer: "42" },
    ])
  })
})
