import { describe, expect, it } from "vitest"
import { Policy } from "./schema.ts"

describe("Policy", () => {
  it("defaults minNodeUsd to $1 and leaves reserveUsd for the engine to work out", () => {
    expect(Policy.parse({ budgetUsd: 10 })).toEqual({ budgetUsd: 10, minNodeUsd: 1, guard: [], protect: [] })
  })

  it("keeps a reserve and minimum it is given", () => {
    expect(Policy.parse({ budgetUsd: 10, minNodeUsd: 0.5, reserveUsd: 2 })).toMatchObject({ minNodeUsd: 0.5, reserveUsd: 2 })
  })

  it("refuses a reserve that takes the whole budget, since no agent could ever start", () => {
    for (const reserveUsd of [10, 12]) {
      const parsed = Policy.safeParse({ budgetUsd: 10, reserveUsd })
      expect(parsed.success).toBe(false)
      expect(parsed.error?.issues).toEqual([expect.objectContaining({ path: ["reserveUsd"], message: `reserveUsd ($${reserveUsd}) must be less than budgetUsd ($10)` })])
    }
  })
})
