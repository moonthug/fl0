import { expect, it } from "vitest"
import { openDb } from "./client.ts"
import { TriggerSeen } from "./trigger-seen.ts"

it("remembers keys per trigger, and that its baseline is taken", () => {
  const db = openDb(":memory:")
  const reviews = new TriggerSeen(db, "merge/approved")
  const opened = new TriggerSeen(db, "build/opened")

  expect(reviews.primed()).toBe(false)
  reviews.add(["r1", "r2"])
  reviews.add(["r2"])

  expect(reviews.primed()).toBe(true)
  expect(reviews.has("r1")).toBe(true)
  expect(reviews.keys().sort()).toEqual(["r1", "r2"])
  expect(opened.primed()).toBe(false)
  expect(opened.has("r1")).toBe(false)
})

it("is primed by a baseline that saw nothing", () => {
  const seen = new TriggerSeen(openDb(":memory:"), "merge/approved")

  seen.add([])

  expect(seen.primed()).toBe(true)
  expect(seen.keys()).toEqual([])
})

it("forgets keys but never its baseline", () => {
  const seen = new TriggerSeen(openDb(":memory:"), "merge/approved")
  seen.add(["r1", "r2"])

  seen.forget(["r1", ""])

  expect(seen.has("r1")).toBe(false)
  expect(seen.has("r2")).toBe(true)
  expect(seen.primed()).toBe(true)
})

it("takes more keys in one go than a single statement holds", () => {
  const seen = new TriggerSeen(openDb(":memory:"), "merge/approved")
  const many = Array.from({ length: 1800 }, (_, i) => `k${i}`)

  seen.add(many)
  seen.forget(many.slice(0, 900))

  expect(seen.keys()).toHaveLength(900)
})
