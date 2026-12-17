import { describe, expect, it } from "vitest"

// This app's tsconfig has no Node types (it targets the Rocket.Chat runtime), so reach process through globalThis.
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env

describe("tests' git", () => {
  it("is pointed away from the person's global and system config", () => {
    expect(env.GIT_CONFIG_GLOBAL).toBe("/dev/null")
    expect(env.GIT_CONFIG_NOSYSTEM).toBe("1")
  })
})
