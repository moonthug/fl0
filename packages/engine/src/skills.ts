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
  // Where its SKILL.md is, for a provider that reads the text itself rather than loading the skill.
  dir?: string
}

export type Resolution = { skills: ResolvedSkill[]; missing: string[] }

// A skill an agent node may pin, as the canvas lists it.
export type SkillInfo = {
  name: string
  source: SkillSource
  description?: string
  // A repo skill that hides the library's skill of the same name.
  overrides: boolean
}

// fl0's own skills. The folder is a Claude Code plugin, so agents load it in place and nothing is copied into the worked repo.
export class SkillLibrary {
  readonly plugin: string

  constructor(readonly dir: string) {
    this.plugin = JSON.parse(readFileSync(join(dir, ".claude-plugin/plugin.json"), "utf8")).name
  }

  names(workspace: string): string[] {
    return [...new Set([...skillNames(repoSkills(workspace)), ...skillNames(join(this.dir, "skills"))])].sort()
  }

  // Described by the SKILL.md that resolve() would pick.
  list(workspace: string): SkillInfo[] {
    const library = new Set(skillNames(join(this.dir, "skills")))
    const repo = new Set(skillNames(repoSkills(workspace)))

    return this.names(workspace).map(name => {
      const source: SkillSource = repo.has(name) ? "repo" : "library"
      const dir = source === "repo" ? join(repoSkills(workspace), name) : join(this.dir, "skills", name)
      const description = frontmatterDescription(readFileSync(join(dir, "SKILL.md"), "utf8"))

      return { name, source, ...(description ? { description } : {}), overrides: source === "repo" && library.has(name) }
    })
  }

  // The worked repo's skill wins over the library's when both have the name.
  resolve(names: string[], workspace: string): Resolution {
    const skills: ResolvedSkill[] = []
    const missing: string[] = []

    for (const name of names) {
      const repoDir = join(repoSkills(workspace), name)
      const libraryDir = join(this.dir, "skills", name)

      if (isSkill(repoDir)) skills.push({ name, source: "repo", hash: hashDir(repoDir), sdkName: name, dir: repoDir })
      else if (isSkill(libraryDir)) skills.push({ name, source: "library", hash: hashDir(libraryDir), sdkName: `${this.plugin}:${name}`, dir: libraryDir })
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

// Only the one key the picker shows, so a plain scan does instead of a YAML parser.
export function frontmatterDescription(text: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  const line = match?.[1]!.split(/\r?\n/).find(l => /^description\s*:/.test(l))
  const value = line?.replace(/^description\s*:\s*/, "").trim().replace(/^(["'])(.*)\1$/, "$2")

  return value || undefined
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
