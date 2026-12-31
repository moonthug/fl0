import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { parseDocument } from "yaml"
import { PROVIDER_IDS, type ProviderId } from "@fl0/graph"
import { z } from "zod"
import { parseDotenv } from "./dotenv.ts"
import { ConfigError } from "./errors.ts"
import { APP_ID, APP_KEY, MACHINE_FILE, readMachineApp } from "./machine.ts"
import { SECRET } from "../mask.ts"

export const CONFIG_FILE = "fl0.yaml"
export const ENV_FILE = ".fl0/.env"

const pathSetting = z.string().min(1)

// The same numbers fl0 run's --budget and --attempts take.
const usd = z.number().positive()
const nodeLimitsSchema = z.strictObject({ budgetUsd: usd.optional(), maxAttempts: z.number().int().min(1).optional() })
const flowLimitsSchema = z.strictObject({ budgetUsd: usd.optional(), nodes: z.record(z.string(), nodeLimitsSchema).optional() })

const slotCount = z.number().int().min(1)
const agentsSchema = z.strictObject({ max: slotCount.optional(), ...Object.fromEntries(PROVIDER_IDS.map(id => [id, slotCount.optional()])) as Record<ProviderId, z.ZodOptional<typeof slotCount>> })
export type AgentsLimits = { max?: number } & Partial<Record<ProviderId, number>>

// A Flow's limits for Runs started in this folder, by Flow id.
export type FlowLimits = z.infer<typeof flowLimitsSchema>
export type FolderLimits = Record<string, FlowLimits>

export const fl0YamlSchema = z.strictObject({
  claude: z.strictObject({ configDir: pathSetting.optional() }).optional(),
  // Codex's folder, signed in with `codex login`; an API key goes in .fl0/.env instead.
  chatgpt: z.strictObject({ configDir: pathSetting.optional() }).optional(),
  db: pathSetting.optional(),
  // A path alone names the Flows folder; as an object it can also list the Flows that start switched off (ADR 0023).
  flows: z.preprocess(v => (typeof v === "string" ? { dir: v } : v), z.strictObject({ dir: pathSetting.optional(), off: z.array(z.string().min(1)).optional(), pauseAfterFailures: z.number().int().positive().optional() })).optional(),
  worktrees: pathSetting.optional(),
  // Opaque until adapters declare their settings (FL0-146); each value is mapped onto the FL0_* variable it reads.
  adapters: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  limits: z.record(z.string(), flowLimitsSchema).optional(),
  // How many agent Nodes run at once across every Run this folder's process drives, in all and per Provider.
  agents: agentsSchema.optional(),
})

export type Fl0Yaml = z.infer<typeof fl0YamlSchema>

// Where a value in force came from, highest precedence first.
export type Source = "env" | ".env" | "fl0.yaml" | "machine.yaml" | "default"

// One environment variable fl0 sets or reads, and the fl0.yaml key it came from, if any.
export type Setting = { name: string; value: string; source: Source; key?: string }

export type LoadOptions = { cwd: string; env?: NodeJS.ProcessEnv; home?: string; fl0Home?: string }

// The variables fl0.yaml's own keys set; everything fl0 reads is still an environment variable underneath.
export const CLAUDE_CONFIG_DIR = "CLAUDE_CONFIG_DIR"
export const CODEX_HOME = "CODEX_HOME"
const OPENAI_API_KEY = "OPENAI_API_KEY"
const CORE = [CLAUDE_CONFIG_DIR, "FL0_REPO", "FL0_DB", "FL0_FLOWS", "FL0_WORKTREES"]

// Names fl0.yaml refuses, since a committed file is no place for a secret.

// The only environment variables fl0 config shows the value of: paths, URLs and ids. Any other name could hold a secret.
const SHOWN = new Set([
  CODEX_HOME,
  ...["FL0_HOME", "FL0_CWD", "FL0_PORT", "FL0_HOST", "FL0_URL", "FL0_UNPINNED", "FL0_CHROMIUM"],
  ...["FL0_GITHUB_REPO", "FL0_GITHUB_ACCOUNT", "FL0_GITHUB_APP_ID", "FL0_GITHUB_APP_KEY", "FL0_GITHUB_APP_INSTALLATION", "FL0_GITHUB_SIGN_COMMITS"],
  ...["FL0_ITSAPLAN_URL", "FL0_ITSAPLAN_SERVER", "FL0_ROCKETCHAT_URL", "FL0_ROCKETCHAT_APP_URL"],
])

// Adapter keys whose variable doesn't follow FL0_<ADAPTER>_<KEY>.
const ALIASES: Record<string, string> = { FL0_GITHUB_APP_KEY_FILE: "FL0_GITHUB_APP_KEY" }

// A folder's fl0: its fl0.yaml and .fl0/.env, resolved against the environment it was started in.
export class Fl0Config {
  private constructor(
    // The nearest folder up from cwd with a fl0.yaml or a .fl0/.env.
    readonly folder: string | undefined,
    readonly file: string | undefined,
    readonly envFile: string | undefined,
    readonly settings: Setting[],
    // Given to each Run of the Flow started here, as its first run.limits event.
    readonly limits: FolderLimits = {},
    // Flows whose triggers start no Runs until someone switches them on; the database wins once they have (ADR 0023).
    readonly flowsOff: readonly string[] = [],
    // The folder's agent slots, shared by every Run the watcher or server drives.
    readonly agents: AgentsLimits = {},
    // A Flow is switched off after this many failed Runs in a row, unless its policy sets its own (ADR 0034).
    readonly flowsPauseAfterFailures?: number,
  ) {}

  // No folder and nothing set, for a command that reads the folder itself.
  static none(): Fl0Config {
    return new Fl0Config(undefined, undefined, undefined, [])
  }

  static load({ cwd, env = process.env, home = homedir(), fl0Home = env.FL0_HOME ?? join(home, ".fl0") }: LoadOptions): Fl0Config {
    const folder = findFolder(cwd)
    const file = folder && existsSync(join(folder, CONFIG_FILE)) ? join(folder, CONFIG_FILE) : undefined
    const envFile = folder && existsSync(join(folder, ENV_FILE)) ? join(folder, ENV_FILE) : undefined

    const yaml = file ? readYaml(file) : {}
    const fromYaml = file ? yamlSettings(yaml, folder!, home) : []
    const fromDotenv = envFile ? parseDotenv(readFileSync(envFile, "utf8"), ENV_FILE) : {}

    // Precedence: an environment variable, .fl0/.env, fl0.yaml, the machine's machine.yaml, the default.
    const names = [...new Set([...fromYaml.map(s => s.name), ...Object.keys(fromDotenv)])]
    const settings = names.map((name): Setting => {
      const yaml = fromYaml.find(s => s.name === name)
      if (env[name] !== undefined) return { name, value: env[name]!, source: "env", key: yaml?.key }
      if (fromDotenv[name] !== undefined) return { name, value: fromDotenv[name]!, source: ".env", key: yaml?.key }

      return yaml!
    })

    // The App's id and key belong together, so the machine's pair is used only where nothing nearer sets either.
    const app = [APP_ID, APP_KEY].some(name => env[name] !== undefined || names.includes(name)) ? undefined : readMachineApp(fl0Home)
    if (app) {
      settings.push({ name: APP_ID, value: app.id, source: MACHINE_FILE }, { name: APP_KEY, value: expandPath(app.keyFile, fl0Home, home), source: MACHINE_FILE })
    }

    return new Fl0Config(folder, file, envFile, settings, yaml.limits ?? {}, yaml.flows?.off ?? [], yaml.agents ?? {}, yaml.flows?.pauseAfterFailures)
  }

  // Sets what the environment doesn't already have, so paths.ts, the adapters and every Agent SDK call read it as before.
  apply(env: NodeJS.ProcessEnv = process.env): void {
    for (const setting of this.settings) if (setting.source !== "env") env[setting.name] = setting.value
  }

  // The Claude Code settings folder agents, judges and suggestions run with.
  claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
    const setting = this.settings.find(s => s.name === CLAUDE_CONFIG_DIR)
    const value = env[CLAUDE_CONFIG_DIR]
    if (!value) return "~/.claude (Claude Code's default)"

    return `${value} (${setting ? describeSource(setting) : "env"})`
  }

  // Every setting `fl0 config` prints, in its order; defaults are what paths.ts falls back to for a core variable nothing sets.
  private walk(env: NodeJS.ProcessEnv, defaults: Record<string, string>): Setting[] {
    const rows: Setting[] = []
    const seen = new Set<string>()
    const add = (setting: Setting) => {
      seen.add(setting.name)
      rows.push(setting)
    }

    for (const name of CORE) {
      const fromEnv: Setting | undefined = env[name] === undefined ? undefined : { name, value: env[name]!, source: "env" }
      add(this.settings.find(s => s.name === name) ?? fromEnv ?? { name, value: defaults[name] ?? "(Claude Code's default)", source: "default" })
    }
    for (const setting of this.settings) if (!seen.has(setting.name)) add(setting)
    for (const name of [CODEX_HOME, OPENAI_API_KEY]) if (!seen.has(name) && env[name] !== undefined) add({ name, value: env[name]!, source: "env" })
    for (const name of Object.keys(env).filter(n => n.startsWith("FL0_")).sort()) {
      if (!seen.has(name)) add({ name, value: env[name]!, source: "env" })
    }
    for (const [field, value] of Object.entries(this.agents)) rows.push({ name: `agents.${field}`, value: String(value), source: "fl0.yaml", key: `agents.${field}` })
    for (const [name, value] of limitRows(this.limits)) rows.push({ name, value: String(value), source: "fl0.yaml", key: name })

    return rows
  }

  // The values `fl0 config` prints as ****, and any variable named as a secret, so the canvas can hide them wherever they appear.
  secretValues(env: NodeJS.ProcessEnv = process.env): string[] {
    const named = Object.entries(env).filter(([name]) => isSecret(name)).map(([name, value]): Setting => ({ name, value: value ?? "", source: "env" }))
    const values = [...this.walk(env, {}), ...named].filter(isMasked).map(s => s.value)

    // A very short value would mask ordinary words.
    return [...new Set(values.filter(v => v.length >= MIN_SECRET))]
  }

  // What `fl0 config` prints, secrets masked; defaults are what paths.ts falls back to for a core variable nothing sets.
  describe(env: NodeJS.ProcessEnv, defaults: Record<string, string>): string[] {
    const settings = this.walk(env, defaults)
    const rows: [string, string, string][] = settings.slice(0, CORE.length).map(s => [s.name, mask(s), describeSource(s)])
    // ChatGPT is optional, but a Flow that names it needs one of the two, so its absence is shown rather than left out.
    const chatgpt = [CODEX_HOME, OPENAI_API_KEY, "CODEX_API_KEY"]
    if (!chatgpt.some(name => env[name] !== undefined || this.settings.some(s => s.name === name))) {
      rows.push([OPENAI_API_KEY, "missing", `for ChatGPT, set chatgpt.configDir in ${CONFIG_FILE} or ${OPENAI_API_KEY} in ${ENV_FILE}`])
    }
    rows.push(...settings.slice(CORE.length).map((s): [string, string, string] => [s.name, mask(s), describeSource(s)]))

    const width = Math.max(...rows.map(([name]) => name.length))
    const valueWidth = Math.max(...rows.map(([, value]) => value.length))
    const header = [
      `fl0.yaml   ${this.file ?? "none found"}`,
      `.env       ${this.envFile ?? "none found"}`,
      "",
    ]

    return [...header, ...rows.map(([name, value, source]) => `${name.padEnd(width)}  ${value.padEnd(valueWidth)}  ${source}`)]
  }
}

// limits.ticket-to-pr.nodes.build.maxAttempts = 5, one row per value.
function limitRows(limits: FolderLimits): [string, number][] {
  return Object.entries(limits).flatMap(([flow, l]) => [
    ...(l.budgetUsd !== undefined ? [[`limits.${flow}.budgetUsd`, l.budgetUsd] as [string, number]] : []),
    ...Object.entries(l.nodes ?? {}).flatMap(([node, n]) => Object.entries(n).map(([field, v]): [string, number] => [`limits.${flow}.nodes.${node}.${field}`, v])),
  ])
}

export function isSecret(name: string): boolean {
  return SECRET.test(name)
}

const MIN_SECRET = 8

// Shown only for a name known to be safe, and never from .env, where secrets live.
function isMasked(setting: Setting): boolean {
  const safe = CORE.includes(setting.name) || setting.key !== undefined || SHOWN.has(setting.name)

  return !safe || setting.source === ".env"
}

const mask = (setting: Setting): string => (isMasked(setting) ? "****" : setting.value)

function describeSource(setting: Setting): string {
  // A limit's name is already its fl0.yaml key, so it isn't said twice.
  return setting.key && setting.key !== setting.name && setting.source === "fl0.yaml" ? `fl0.yaml ${setting.key}` : setting.source
}

// The nearest folder up from cwd with a fl0.yaml, as the launcher finds it; only without one, the nearest with a .fl0/.env.
export function findFolder(cwd: string): string | undefined {
  return nearest(cwd, CONFIG_FILE) ?? nearest(cwd, ENV_FILE)
}

function nearest(cwd: string, file: string): string | undefined {
  for (let at = resolve(cwd); ; at = dirname(at)) {
    if (existsSync(join(at, file))) return at
    // A git checkout's or worktree's top ends the search, so a Run's worktree inside a folder never loads that folder's fl0.
    if (existsSync(join(at, ".git")) || dirname(at) === at) return undefined
  }
}

export function readYaml(file: string): Fl0Yaml {
  const doc = parseDocument(readFileSync(file, "utf8"))
  // The parser's own message quotes the broken line, which may hold a secret, so only its line and code are given.
  const [error] = doc.errors
  if (error) throw new ConfigError(`${CONFIG_FILE} line ${error.linePos?.[0].line ?? "?"}: not valid YAML (${error.code})`)

  const parsed = fl0YamlSchema.safeParse(doc.toJS() ?? {})
  if (!parsed.success) throw new ConfigError(parsed.error.issues.map(formatIssue).join("\n"))

  return parsed.data
}

function formatIssue(issue: z.core.$ZodIssue): string {
  const at = issue.path.map(String)
  const where = (path: string[]) => `${CONFIG_FILE}: ${path.join(".") || "(root)"}`

  if (issue.code === "unrecognized_keys") {
    const known = knownKeys(at)

    return issue.keys.map(key => `${where([...at, key])}: unknown key; expected ${known.length ? `one of ${known.join(", ")}` : "none here"}`).join("\n")
  }
  if (issue.code === "invalid_type") return `${where(at)}: expected ${issue.expected}`

  return `${where(at)}: ${issue.message}`
}

// The keys fl0.yaml allows at a path, for an unknown key's message.
function knownKeys(path: string[]): string[] {
  let schema: z.ZodType = fl0YamlSchema
  for (const key of path) {
    const inner = schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodType) : schema
    // A record's key is a name of the person's choosing, such as a Flow id.
    if (inner instanceof z.ZodRecord) {
      schema = inner.valueType as z.ZodType
      continue
    }
    const shape = objectShape(schema)
    if (!shape?.[key]) return []
    schema = shape[key]
  }

  return Object.keys(objectShape(schema) ?? {})
}

function objectShape(schema: z.ZodType): Record<string, z.ZodType> | undefined {
  const unwrapped = schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodType) : schema
  // flows is read through a preprocess, whose output is the object.
  const inner = unwrapped instanceof z.ZodPipe ? (unwrapped.out as z.ZodType) : unwrapped

  return inner instanceof z.ZodObject ? (inner.shape as Record<string, z.ZodType>) : undefined
}

function yamlSettings(yaml: Fl0Yaml, folder: string, home: string): Setting[] {
  const path = (value: string) => expandPath(value, folder, home)
  const set = (name: string, value: string, key?: string): Setting => ({ name, value, source: key ? "fl0.yaml" : "default", key })
  const settings: Setting[] = [
    // The folder is the repo its Flows work on, as `fl0 up` already has it.
    set("FL0_REPO", folder),
    yaml.db ? set("FL0_DB", path(yaml.db), "db") : set("FL0_DB", join(folder, DEFAULT_DB)),
    yaml.flows?.dir ? set("FL0_FLOWS", path(yaml.flows.dir), "flows") : set("FL0_FLOWS", join(folder, ".fl0/flows")),
    yaml.worktrees ? set("FL0_WORKTREES", path(yaml.worktrees), "worktrees") : set("FL0_WORKTREES", join(folder, ".fl0/worktrees")),
  ]
  // Left out, Claude Code picks its own folder.
  if (yaml.claude?.configDir) settings.push(set(CLAUDE_CONFIG_DIR, path(yaml.claude.configDir), "claude.configDir"))
  // Left out, Codex uses ~/.codex.
  if (yaml.chatgpt?.configDir) settings.push(set(CODEX_HOME, path(yaml.chatgpt.configDir), "chatgpt.configDir"))

  for (const [id, values] of Object.entries(yaml.adapters ?? {})) settings.push(...adapterSettings(id, values, path))

  return settings
}

// An old .fl0/fl0.db is never picked, since it may be stale; fl0 move-db copies the live one here.
export const DEFAULT_DB = ".fl0/fl0.sqlite"

// adapters.github.app.id becomes FL0_GITHUB_APP_ID, the variable the adapter reads today.
function adapterSettings(id: string, values: Record<string, unknown>, path: (value: string) => string, keys: string[] = []): Setting[] {
  return Object.entries(values).flatMap(([key, value]): Setting[] => {
    const at = [...keys, key]
    const dotted = ["adapters", id, ...at].join(".")
    if (value && typeof value === "object" && !Array.isArray(value)) return adapterSettings(id, value as Record<string, unknown>, path, at)
    if (!["string", "number", "boolean"].includes(typeof value)) throw new ConfigError(`${CONFIG_FILE}: ${dotted}: expected a string, number or boolean`)

    const raw = `FL0_${[id, ...at].map(snake).join("_")}`
    const name = ALIASES[raw] ?? raw
    if (isSecret(name)) throw new ConfigError(`${CONFIG_FILE}: ${dotted}: a secret belongs in ${ENV_FILE} as ${name}, not in ${CONFIG_FILE}`)

    const text = String(value)

    return [{ name, value: /(File|Dir)$/.test(key) ? path(text) : text, source: "fl0.yaml", key: dotted }]
  })
}

const snake = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()

// ~ is the home folder, and a relative path is the folder's, wherever fl0 was started.
export function expandPath(value: string, folder: string, home: string): string {
  if (value === "~") return home
  if (value.startsWith("~/")) return join(home, value.slice(2))

  return isAbsolute(value) ? value : resolve(folder, value)
}
