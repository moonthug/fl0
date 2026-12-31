import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { FlowSwitches } from "./flow-switches.ts"

describe("FlowSwitches", () => {
  it("has no state for a Flow nobody switched", () => {
    expect(new FlowSwitches(openDb(":memory:")).get("a")).toBeUndefined()
  })

  it("keeps the last switch of each Flow, with who and when", () => {
    const db = openDb(":memory:")
    const off = new FlowSwitches(db).set("a", false, "alice")
    const on = new FlowSwitches(db).set("a", true, "bob")

    expect(off).toEqual({ enabled: false, by: "alice", at: expect.any(String) })
    expect(new FlowSwitches(db).get("a")).toEqual(on)
    expect(on).toMatchObject({ enabled: true, by: "bob" })
    expect([...new FlowSwitches(db).all().keys()]).toEqual(["a"])
  })
})

describe("FlowSwitches runIds", () => {
  it("keeps the Runs that switched a Flow off, and clears them when it is switched on", () => {
    const db = openDb(":memory:")
    const off = new FlowSwitches(db).set("a", false, "fl0 (2 failed Runs in a row)", ["r1", "r2"])

    expect(off.runIds).toEqual(["r1", "r2"])
    expect(new FlowSwitches(db).get("a")).toEqual(off)
    expect(new FlowSwitches(db).all().get("a")?.runIds).toEqual(["r1", "r2"])
    expect(new FlowSwitches(db).set("a", true, "bob", ["r3"]).runIds).toBeUndefined()
    expect(new FlowSwitches(db).get("a")?.runIds).toBeUndefined()
  })
})
