import { describe, expect, it } from "vitest"
import { createGithub, createItsaplan, createRocketChat } from "./index.ts"
import { marker, withMarker } from "./idempotency.ts"

describe("op effects", () => {
  const adapters = {
    github: createGithub({ repo: "acme/widgets" }),
    itsaplan: createItsaplan({ client: async () => { throw new Error("not reached") } }),
    rocketchat: createRocketChat({ client: async () => { throw new Error("not reached") } }),
  }

  it("every built-in op declares its effect, so validate can tell whether a retry is safe", () => {
    const missing = Object.entries(adapters).flatMap(([id, a]) => Object.entries(a.ops).filter(([, op]) => !op.effect).map(([name]) => `${id}.${name}`))
    expect(missing).toEqual([])
  })

  it("the ops that post are keyed", () => {
    expect(adapters.github.ops.comment!.effect).toBe("keyed")
    expect(adapters.itsaplan.ops.comment!.effect).toBe("keyed")
    expect(adapters.itsaplan.ops.createIssue!.effect).toBe("keyed")
    expect(adapters.itsaplan.ops.createIssues!.effect).toBe("keyed")
    expect(adapters.rocketchat.ops.sendMessage!.effect).toBe("keyed")
    expect(adapters.rocketchat.ops.reply!.effect).toBe("keyed")
  })
})

describe("marker", () => {
  it("is an HTML comment, so Markdown hides it, ended so one key never matches a longer one", () => {
    expect(marker("r:n:1")).toBe("<!-- fl0:r:n:1 -->")
    expect(withMarker("Done", "r:n:1")).toBe("Done\n\n<!-- fl0:r:n:1 -->")
    expect(withMarker("Done", "r:n:10").includes(marker("r:n:1"))).toBe(false)
  })
})
