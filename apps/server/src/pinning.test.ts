import { describe, expect, it } from "vitest"
import { needsRelease } from "./pinning.ts"

const flow = (type: "worktree" | "shared") => ({ workspace: { type } }) as Parameters<typeof needsRelease>[0]

describe("needsRelease", () => {
  it("holds a worktree flow on fl0's own repo to a pinned release", () => {
    expect(needsRelease(flow("worktree"), { ownRepo: true, unpinned: false })).toBe(true)
  })

  it("lets it run from a release, with FL0_UNPINNED, on another repo, or in the shared folder", () => {
    expect(needsRelease(flow("worktree"), { ownRepo: true, release: "v0.9", unpinned: false })).toBe(false)
    expect(needsRelease(flow("worktree"), { ownRepo: true, unpinned: true })).toBe(false)
    expect(needsRelease(flow("worktree"), { ownRepo: false, unpinned: false })).toBe(false)
    expect(needsRelease(flow("shared"), { ownRepo: true, unpinned: false })).toBe(false)
  })
})
