import { describe, expect, it } from "vitest"
import { setPinned, skillRows, type SkillInfo } from "./skills.ts"

const available: SkillInfo[] = [
  { name: "done", source: "repo", description: "Repo check.", overrides: true },
  { name: "tdd", source: "library", description: "Test first.", overrides: false },
]

describe("skillRows", () => {
  it("marks the pinned skills among those listed", () => {
    expect(skillRows(available, ["tdd"])).toEqual([
      { ...available[0], pinned: false, missing: false },
      { ...available[1], pinned: true, missing: false },
    ])
  })

  it("keeps a pinned skill the server no longer lists, flagged as missing", () => {
    expect(skillRows(available, ["ghost", "done", "ghost"]).slice(2)).toEqual([{ name: "ghost", pinned: true, missing: true }])
  })
})

describe("setPinned", () => {
  it("appends a pinned skill once and keeps the existing order", () => {
    expect(setPinned(["tdd"], "done", true)).toEqual(["tdd", "done"])
    expect(setPinned(["tdd", "done"], "done", true)).toEqual(["tdd", "done"])
  })

  it("unpins a skill, including one that no longer exists", () => {
    expect(setPinned(["ghost", "tdd"], "ghost", false)).toEqual(["tdd"])
  })
})
