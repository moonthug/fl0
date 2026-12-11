import { describe, expect, it } from "vitest"
import { openDb } from "./client.ts"
import { RunLeases } from "./run-leases.ts"

describe("RunLeases", () => {
  it("gives a run to one owner at a time, and to the next once the lease lapses", () => {
    const db = openDb(":memory:")
    let now = 1_000
    const a = new RunLeases(db, "a", 100, () => now)
    const b = new RunLeases(db, "b", 100, () => now)

    expect(a.acquire("r1")).toBe(true)
    expect(a.acquire("r1")).toBe(true)
    expect(b.acquire("r1")).toBe(false)
    expect(b.holder("r1")).toBe("a")
    expect(b.acquire("r2")).toBe(true)

    now += 101
    expect(a.holder("r1")).toBeUndefined()
    expect(b.acquire("r1")).toBe(true)
    expect(a.acquire("r1")).toBe(false)
  })

  it("renews a lease when its owner acquires it again, and frees it on release", () => {
    const db = openDb(":memory:")
    let now = 0
    const a = new RunLeases(db, "a", 100, () => now)
    const b = new RunLeases(db, "b", 100, () => now)
    a.acquire("r1")
    now = 90
    a.acquire("r1")
    now = 150
    expect(b.acquire("r1")).toBe(false)

    b.release("r1")
    expect(a.holder("r1")).toBe("a")
    a.release("r1")
    expect(b.acquire("r1")).toBe(true)
  })

  it("tells a lapsed lease from a live one and from none", () => {
    const db = openDb(":memory:")
    let now = 0
    const a = new RunLeases(db, "a", 100, () => now)
    a.acquire("r1")

    expect(a.lapsed("r1")).toBe(false)
    expect(a.lapsed("r2")).toBe(false)
    now = 101
    expect(a.lapsed("r1")).toBe(true)
  })
})
