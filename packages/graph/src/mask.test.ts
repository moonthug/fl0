import { describe, expect, it } from "vitest"
import { maskDeep, maskSecrets } from "./mask.ts"

describe("maskSecrets", () => {
  it("masks tokens of a known shape, assigned secrets and given values", () => {
    expect(maskSecrets("push ghp_abcdefghijklmnopqrstuvwxyz0123 now")).toBe("push **** now")
    expect(maskSecrets("GH_TOKEN=abc123 ok")).toBe("GH_TOKEN=**** ok")
    expect(maskSecrets("pass is hunter22", ["hunter22"])).toBe("pass is ****")
  })

  it("leaves prose about tokens alone", () => {
    expect(maskSecrets("input tokens: 182000")).toBe("input tokens: 182000")
  })
})

describe("maskDeep", () => {
  it("masks every string inside, and a field named as a secret whatever its value", () => {
    expect(maskDeep({ a: ["x hunter22"], apiToken: "plain", n: 1 }, t => maskSecrets(t, ["hunter22"]))).toEqual({ a: ["x ****"], apiToken: "****", n: 1 })
  })
})
