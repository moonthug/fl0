import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

export type SkillSource = "repo" | "library"

export type ResolvedSkill = {
  name: string
  source: SkillSource
  // A hash of every file in the skill, so a run records exactly what the agent was given.
  hash: string
  // The name the Agent SDK knows it by: library skills are namespaced by the library plugin.
  sdkName: string
}

export type Resolution = { skills: ResolvedSkill[]; missing: string[] }

// fl0's own skills. The folder is a Claude Code plugin, so agents load it in place and nothing is copied into the worked repo.
export class SkillLibrary {
  readonly plugin: string

  constructor(readonly dir: string) {
    this.plugin = JSON.parse(readFileSync(join(dir, ".claude-plugin/plugin.json"), "utf8")).name
  }

  names(workspace: string): string[] {
    return [...new Set([...skillNames(repoSkills(workspace)), ...skillNames(join(this.dir, "skills"))])].sort()
  }

  // The worked repo's skill wins over the library's when both have the name.
  resolve(names: string[], workspace: string): Resolution {
    const skills: ResolvedSkill[] = []
    const missing: string[] = []

    for (const name of names) {
      const repoDir = join(repoSkills(workspace), name)
      const libraryDir = join(this.dir, "skills", name)

      if (isSkill(repoDir)) skills.push({ name, source: "repo", hash: hashDir(repoDir), sdkName: name })
      else if (isSkill(libraryDir)) skills.push({ name, source: "library", hash: hashDir(libraryDir), sdkName: `${this.plugin}:${name}` })
      else missing.push(name)
    }

    return { skills, missing }
  }
}

const repoSkills = (workspace: string) => join(workspace, ".claude/skills")

const isSkill = (dir: string) => existsSync(join(dir, "SKILL.md"))

function skillNames(dir: string): string[] {
  if (!existsSync(dir)) return []

  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && isSkill(join(dir, entry.name)))
    .map(entry => entry.name)
}

function hashDir(dir: string): string {
  const hash = createHash("sha256")
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(dir, join(entry.parentPath, entry.name)))
    .sort()

  for (const file of files) hash.update(file).update("\0").update(readFileSync(join(dir, file))).update("\0")

  return hash.digest("hex").slice(0, 12)
}
