import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { RunChanges } from "./run-changes.ts"

describe("RunChanges", () => {
  it("hands a change to one taker, once", () => {
    const db = openDb(":memory:")
    new RunChanges(db).request("r1", { budgetUsd: 25, by: "alice" })

    expect(new RunChanges(db).take("r1")).toEqual([{ budgetUsd: 25, by: "alice" }])
    expect(new RunChanges(db).take("r1")).toEqual([])
  })

  it("hands two changes back in the order they were asked", () => {
    const db = openDb(":memory:")
    const changes = new RunChanges(db)
    changes.request("r1", { budgetUsd: 25, by: "alice" })
    changes.request("r2", { budgetUsd: 9, by: "carol" })
    changes.request("r1", { nodes: { build: { maxAttempts: 5 } }, by: "bob" })

    expect(changes.take("r1")).toEqual([{ budgetUsd: 25, by: "alice" }, { nodes: { build: { maxAttempts: 5 } }, by: "bob" }])
    expect(changes.take("r2")).toEqual([{ budgetUsd: 9, by: "carol" }])
  })
})
