import { siGithub, siMatrix, siRocketdotchat } from "simple-icons"
import { describe, expect, it } from "vitest"
import { createGithub, itsaplan, matrix, rocketchat } from "./index.ts"

const ITSAPLAN_MARK = `<rect x="13" y="14.3" width="6" height="3.4" rx="1.7" fill="currentColor" opacity="0.4"/><circle cx="9.5" cy="16" r="6" fill="currentColor"/><rect x="17" y="10.5" width="11" height="11" rx="3.4" fill="none" stroke="currentColor" stroke-width="3"/>`

describe("adapter icons", () => {
  it("draws github, matrix and rocketchat with their Simple Icons paths", () => {
    expect(createGithub().icon).toEqual({ viewBox: "0 0 24 24", body: `<path d="${siGithub.path}"/>` })
    expect(matrix.icon).toEqual({ viewBox: "0 0 24 24", body: `<path d="${siMatrix.path}"/>` })
    expect(rocketchat.icon).toEqual({ viewBox: "0 0 24 24", body: `<path d="${siRocketdotchat.path}"/>` })
  })

  it("draws itsaplan with its own mark, exactly", () => {
    expect(itsaplan.icon).toEqual({ viewBox: "0 0 32 32", body: ITSAPLAN_MARK })
  })
})
