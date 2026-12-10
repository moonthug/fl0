import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { frontmatterDescription, SkillLibrary } from "./skills.ts"

const skill = (dir: string, name: string, head: string) => {
  mkdirSync(join(dir, name), { recursive: true })
  writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\n${head}---\nBody.\n`)
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "fl0-skills-"))
  const libraryDir = join(root, "library")
  const workspace = join(root, "repo")
  mkdirSync(join(libraryDir, ".claude-plugin"), { recursive: true })
  writeFileSync(join(libraryDir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "fl0" }))
  skill(join(libraryDir, "skills"), "tdd", "description: Test first.\n")
  skill(join(libraryDir, "skills"), "done", "description: The library's check.\n")
  skill(join(workspace, ".claude/skills"), "done", "description: \"The repo's check.\"\n")
  skill(join(workspace, ".claude/skills"), "local", "")

  return { workspace, library: new SkillLibrary(libraryDir) }
}

describe("SkillLibrary.list", () => {
  it("lists each skill once, with its source, description and whether it overrides the library", () => {
    const { workspace, library } = setup()

    expect(library.list(workspace)).toEqual([
      { name: "done", source: "repo", description: "The repo's check.", overrides: true },
      { name: "local", source: "repo", overrides: false },
      { name: "tdd", source: "library", description: "Test first.", overrides: false },
    ])
  })

  it("lists only the library when the worked repo has no skills", () => {
    const { library } = setup()

    expect(library.list(join(tmpdir(), "no-such-repo")).map(s => [s.name, s.source])).toEqual([["done", "library"], ["tdd", "library"]])
  })
})

describe("frontmatterDescription", () => {
  it("reads the description only from frontmatter", () => {
    expect(frontmatterDescription("---\nname: a\ndescription: 'Quoted.'\n---\n")).toBe("Quoted.")
    expect(frontmatterDescription("# Title\ndescription: not frontmatter\n")).toBeUndefined()
    expect(frontmatterDescription("---\nname: a\ndescription:\n---\n")).toBeUndefined()
  })
})
