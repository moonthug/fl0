import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openDb } from "@fl0/db"
import { describe, expect, it } from "vitest"
import { Fl0Config } from "./config/config.ts"
import { FlowSwitch } from "./flow-switch.ts"

describe("a Flow's switch", () => {
  it("is on with no row and nothing in fl0.yaml", () => {
    expect(new FlowSwitch(openDb(":memory:")).state("a")).toEqual({ enabled: true, by: null, at: null })
  })

  it("starts off when fl0.yaml lists the Flow under flows.off, and the database wins once switched", () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-switch-"))
    writeFileSync(join(dir, "fl0.yaml"), "flows:\n  off: [nightly]\n")
    const config = Fl0Config.load({ cwd: dir })
    const db = openDb(":memory:")
    const switches = new FlowSwitch(db, config.flowsOff)

    expect(switches.state("nightly")).toEqual({ enabled: false, by: "fl0.yaml", at: null })
    expect(switches.enabled("other")).toBe(true)

    switches.set("nightly", true, "alice")
    expect(new FlowSwitch(db, config.flowsOff).state("nightly")).toMatchObject({ enabled: true, by: "alice" })
    switches.set("other", false, "bob")
    expect(new FlowSwitch(db, config.flowsOff).enabled("other")).toBe(false)
  })

  it("refuses an unknown key under flows in fl0.yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-switch-"))
    writeFileSync(join(dir, "fl0.yaml"), "flows:\n  paused: [nightly]\n")

    expect(() => Fl0Config.load({ cwd: dir })).toThrow(/paused/)
  })
})
