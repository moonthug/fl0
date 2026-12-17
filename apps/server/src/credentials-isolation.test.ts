import { describe, expect, it } from "vitest"
import { withoutCredentials } from "../../../vitest.shared.ts"

describe("tests' credentials", () => {
  it("blanks every service's settings and leaves the rest alone, so a test can't post to the real ones", () => {
    const env = { FL0_ROCKETCHAT_APP_URL: "https://chat", FL0_ROCKETCHAT_APP_SECRET: "s", FL0_ITSAPLAN_TOKEN: "t", FL0_GITHUB_APP_KEY: "k", FL0_HOME: "/h", PATH: "/bin" }

    expect(withoutCredentials(env)).toEqual({ FL0_ROCKETCHAT_APP_URL: "", FL0_ROCKETCHAT_APP_SECRET: "", FL0_ITSAPLAN_TOKEN: "", FL0_GITHUB_APP_KEY: "" })
  })

  it("sees none in its own environment", () => {
    expect(Object.entries(process.env).filter(([name, value]) => value && /^FL0_(ROCKETCHAT|ITSAPLAN|GITHUB)_/.test(name))).toEqual([])
  })
})
