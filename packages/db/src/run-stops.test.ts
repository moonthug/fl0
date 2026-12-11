import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { RunStops } from "./run-stops.ts"

describe("RunStops", () => {
  it("hands a stop request to one taker, once", () => {
    const db = openDb(":memory:")
    new RunStops(db).request("r1", "alice")

    expect(new RunStops(db).take("r1")).toEqual({ by: "alice" })
    expect(new RunStops(db).take("r1")).toBeUndefined()
  })

  it("has nothing to take for a run nobody asked to stop", () => {
    expect(new RunStops(openDb(":memory:")).take("r1")).toBeUndefined()
  })
})
