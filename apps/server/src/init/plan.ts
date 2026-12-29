import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { stringify, type Document } from "yaml"
import type { MachineApp } from "../config/machine.ts"
import { oldDatabase, runsIn } from "../move-db.ts"

// git in a folder: its output, or undefined when it fails.
export type Git = (args: string[], cwd: string) => string | undefined

// Everything fl0 init will write, built in memory and written in one go once every question is answered.
export interface InitPlan {
  folder: string
  yaml: Document
  // Whether fl0.yaml is there already, so an unchanged one isn't rewritten.
  yamlExists: boolean
  yamlChanged: boolean
  // The file as read, and the values replaced in it in place, so every other byte stays; a new key rewrites it whole.
  yamlSource: string
  splices: { start: number; end: number; text: string }[]
  structural: boolean
  // By variable name; only what changes.
  env: Record<string, string>
  // Variables taken out of .fl0/.env, as an adapter no longer wanted leaves.
  envRemove: string[]
  // The GitHub App for every folder on this machine, when it changes.
  machineApp?: { file: string; app: MachineApp }
  // The new .gitignore text, when it changes.
  gitignore?: string
  // A database from before, copied to the one fl0 will use.
  copyDb?: { from: string; to: string }
  // A Flow to try, copied into the folder's Flows.
  smokeFlow?: { from: string; to: string }
}

export type ClaudeDir = { path: string; shown: string; current: boolean; login: boolean }

// ~/.claude and every ~/.claude-* folder, the one this shell uses marked, and whether each has a login.
export function claudeDirs(home: string, env: Record<string, string | undefined>): ClaudeDir[] {
  const current = env.CLAUDE_CONFIG_DIR ? resolve(env.CLAUDE_CONFIG_DIR) : join(home, ".claude")
  const found = readdirSync(home, { withFileTypes: true })
    .filter(e => (e.name === ".claude" || e.name.startsWith(".claude-")) && isDir(join(home, e.name)))
    .map(e => join(home, e.name))
    .sort((a, b) => (a.endsWith("/.claude") ? -1 : b.endsWith("/.claude") ? 1 : a.localeCompare(b)))
  if (!found.includes(current) && existsSync(current)) found.push(current)

  return found.map(path => ({ path, shown: tilde(path, home), current: path === current, login: hasLogin(path, home) }))
}

// A login Claude Code keeps in the folder; ~/.claude keeps its account in ~/.claude.json. On macOS the token itself is in the Keychain.
export function hasLogin(dir: string, home: string): boolean {
  if (existsSync(join(dir, ".credentials.json"))) return true
  const account = resolve(dir) === join(home, ".claude") ? join(home, ".claude.json") : join(dir, ".claude.json")
  try {
    return readFileSync(account, "utf8").includes('"oauthAccount"')
  } catch {
    return false
  }
}

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export const tilde = (path: string, home: string) => (path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)

// owner/name of the folder's origin on GitHub, from its ssh or https URL.
export function originRepo(folder: string, git: Git): string | undefined {
  const url = git(["remote", "get-url", "origin"], folder)?.trim()
  const match = url && /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url)

  return match ? `${match[1]}/${match[2]}` : undefined
}

// Runs from before each fl0 had its own database (ADR 0015), wherever they really lived; none once the database fl0 will use holds Runs.
export function previousDb(folder: string, target: string, fl0Home: string): string | undefined {
  // Any command that opens the database makes it, so an empty one is still waiting for its old Runs.
  if (existsSync(target) && runsIn(target)) return undefined

  return oldDatabase(folder, fl0Home).from
}

// The tools fl0 runs that aren't on PATH.
export function missingTools(which: (tool: string) => boolean): string[] {
  return ["gh", "git", "claude"].filter(tool => !which(tool))
}

// Everything in .fl0 but its Flows, which are worth committing; ignoring .fl0/ itself would stop git looking inside for them.
export const IGNORE_FL0 = "/.fl0/*\n!/.fl0/flows/\n"

// A .gitignore's text with IGNORE_FL0 in it: a line ignoring all of .fl0 is replaced, and one already there is left.
export function ignoreFl0(text: string): string | undefined {
  const lines = text.split("\n")
  if (lines.some(line => line.trim() === "/.fl0/*")) return undefined
  const whole = lines.findIndex(line => /^\/?\.fl0\/?$/.test(line.trim()))
  if (whole >= 0) return [...lines.slice(0, whole), IGNORE_FL0.trimEnd(), ...lines.slice(whole + 1)].join("\n")

  return `${text}${text && !text.endsWith("\n") ? "\n" : ""}${IGNORE_FL0}`
}

// Why git would take .fl0/.env, with its secrets, into a commit; nothing when it won't.
export function trackedSecretWarning(folder: string, git: Git): string | undefined {
  if (git(["rev-parse", "--show-toplevel"], folder) === undefined) return undefined
  if (git(["ls-files", "--error-unmatch", ".fl0/.env"], folder) !== undefined) return ".fl0/.env is tracked by git, and holds secrets: git rm --cached .fl0/.env"
  if (git(["check-ignore", "-q", ".fl0/.env"], folder) === undefined) return ".fl0/.env isn't ignored by git, and holds secrets: add /.fl0/* and !/.fl0/flows/ to .gitignore"

  return undefined
}

// .env text with each given variable set, and each removed one gone: a line that sets it is replaced in place, a new one goes at the end.
export function editDotenv(text: string, changes: Record<string, string>, remove: string[] = []): string {
  const left = new Map(Object.entries(changes))
  const lines = text ? text.replace(/\n$/, "").split("\n") : []
  const named = (line: string) => /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line.trim())?.[1]
  const gone = new Set(remove.filter(name => !left.has(name)))
  const edited = lines.filter(line => !gone.has(named(line) ?? "")).map(line => {
    const name = named(line)
    if (!name || !left.has(name)) return line
    const value = left.get(name)!
    left.delete(name)

    return `${name}=${quote(value)}`
  })
  for (const [name, value] of left) edited.push(`${name}=${quote(value)}`)

  return edited.length ? `${edited.join("\n")}\n` : ""
}

// Bare when it reads back the same, else quoted the way parseDotenv unquotes it.
function quote(value: string): string {
  if (/^[\w./:@+,%=~-]*$/.test(value)) return value
  if (!value.includes("'") && !value.includes("\n")) return `'${value}'`

  return `"${value.replace(/\n/g, "\\n")}"`
}

// fl0.yaml's new text: the old one with values replaced where they stood, or the document written out when a key was added.
export function renderYaml(plan: InitPlan): string {
  if (plan.structural) return String(plan.yaml)

  return [...plan.splices].sort((a, b) => b.start - a.start).reduce((text, s) => text.slice(0, s.start) + s.text + text.slice(s.end), plan.yamlSource)
}

// A value as YAML writes it on its own, quoted when it would otherwise read as something else.
export const yamlScalar = (value: unknown) => stringify(value).trimEnd()
