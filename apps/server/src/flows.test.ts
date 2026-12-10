import { describe, expect, it } from "vitest"
import { adapters } from "./adapters.ts"
import { FlowFolder } from "./flows.ts"
import { flowsDir } from "./paths.ts"

describe("flows/", () => {
  it("every flow names adapters, ops and triggers that exist, with args they accept", async () => {
    const entries = await new FlowFolder(flowsDir, undefined, adapters).list()

    expect(entries.flatMap(e => (e.ok ? [] : e.issues.map(i => `${e.id} ${i.path}: ${i.message}`)))).toEqual([])
  })
})
