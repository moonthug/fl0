import { describe, expect, it } from "vitest"
import { loadLastFlow, saveLastFlow } from "./lastFlow.ts"

describe("the last Flow open", () => {
  it("is kept by the browser", () => {
    const kept = new Map<string, string>()
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } as Storage
    expect(loadLastFlow(storage)).toBeUndefined()

    saveLastFlow("f1", storage)
    expect(loadLastFlow(storage)).toBe("f1")
  })

  it("is nothing where storage is refused", () => {
    const refuse = () => { throw new Error("denied") }
    const storage = { getItem: refuse, setItem: refuse } as unknown as Storage

    expect(() => saveLastFlow("f1", storage)).not.toThrow()
    expect(loadLastFlow(storage)).toBeUndefined()
  })
})
