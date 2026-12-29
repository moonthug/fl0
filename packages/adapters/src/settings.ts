import { homedir } from "node:os"
import { fieldHelp } from "@fl0/graph"
import { z } from "zod"

export type Env = Record<string, string | undefined>

// One value an adapter needs, as it sits under `adapters.<id>` in fl0.yaml.
export interface Setting {
  // A dot nests it: `app.id` is `app: { id }`.
  key: string
  // Its name on screen, such as `API key`.
  label: string
  description: string
  example: string
  // Where to get the value, in the one line `fl0 init` has room for.
  hint?: string
  // False for a setting fl0 still reads but `fl0 init` no longer offers.
  offered?: boolean
  // Checks the value as text, the way an environment variable holds it; carries the description and example as help.
  schema: z.ZodType<string, string>
  required: boolean
  // A secret lives in .fl0/.env under its env name, never in fl0.yaml, which is committed.
  secret: boolean
  // The FL0_* variable that still sets it, and wins over fl0.yaml.
  env?: string
  default?: string
  // Keys that must be set too once this one is, such as app.keyFile with app.id.
  with?: string[]
}

// What to make on the other side, in order, and which settings each step gives.
export interface SetupStep {
  do: string
  gives?: string[]
}

export interface SetupGuide {
  summary: string
  steps: SetupStep[]
}

// Everything `fl0 init` and the config loader need to know about an adapter's settings, without creating it.
export interface AdapterSettings {
  id: string
  // The service as its own people write it.
  name: string
  settings: Setting[]
  guide: SetupGuide
}

// An adapter's answer to "can you connect?": who it acts as, or what is wrong and how to fix it. Never carries a secret.
export type CheckResult = { ok: true; message: string } | { ok: false; message: string; fix: string }

type SettingInput = Omit<Setting, "schema" | "required" | "secret"> & { schema?: z.ZodType<string, string>; required?: boolean; secret?: boolean }

export function setting(input: SettingInput): Setting {
  const schema = (input.schema ?? z.string().min(1)).meta(fieldHelp([input.description], [input.example]))

  return { ...input, schema, required: input.required ?? false, secret: input.secret ?? false }
}

export const defineSettings = (settings: AdapterSettings) => settings

// The settings object as dotted keys, each value as text; a YAML number or boolean reads as the text it would be in .env.
export function flattenSettings(settings: unknown, prefix = ""): Record<string, string> {
  if (!settings || typeof settings !== "object") return {}
  const flat: Record<string, string> = {}
  for (const [key, value] of Object.entries(settings)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === "object" && !Array.isArray(value)) Object.assign(flat, flattenSettings(value, path))
    else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") flat[path] = String(value)
  }

  return flat
}

// Where a person sets a value, in the words an error or `fl0 init` shows them.
export function whereToSet(id: string, s: Setting): string {
  if (s.secret && s.env) return `${s.env} in .fl0/.env`
  const key = `adapters.${id}.${s.key} in fl0.yaml`

  return s.env ? `${key} (or ${s.env})` : key
}

export interface SettingProblem {
  key: string
  env?: string
  // Plain words, never the value itself, which may be a secret.
  message: string
}

export interface ResolvedSettings {
  // By env name, only what was set: hand it to the adapter, or to code that reads FL0_* variables.
  env: Record<string, string>
  // By key, with defaults filled in.
  values: Record<string, string>
  missing: SettingProblem[]
  invalid: SettingProblem[]
  // Keys of secrets found in the settings object, which belong in .fl0/.env; they are still used.
  misplaced: string[]
  unknown: string[]
}

// Each value, highest first: its variable, the settings object (fl0.yaml), its default; pass `env` as .fl0/.env overlaid with the process's.
export function resolveSettings(decl: AdapterSettings, settings: unknown, env: Env = {}): ResolvedSettings {
  const given = flattenSettings(settings)
  const known = new Set(decl.settings.map(s => s.key))
  const resolved: ResolvedSettings = { env: {}, values: {}, missing: [], invalid: [], misplaced: [], unknown: Object.keys(given).filter(k => !known.has(k)) }

  for (const s of decl.settings) {
    // An empty variable reads as unset, as the adapters always have.
    const value = (s.env && env[s.env]) || given[s.key] || undefined
    if (s.secret && given[s.key]) resolved.misplaced.push(s.key)
    if (value === undefined) {
      if (s.default !== undefined) resolved.values[s.key] = s.default
      continue
    }

    const parsed = s.schema.safeParse(value)
    if (!parsed.success) resolved.invalid.push({ key: s.key, env: s.env, message: `${s.key} ${parsed.error.issues[0]?.message ?? "is not valid"}` })
    resolved.values[s.key] = value
    if (s.env) resolved.env[s.env] = value
  }

  for (const s of decl.settings) {
    const needed = s.required || decl.settings.some(other => other.with?.includes(s.key) && resolved.values[other.key] !== undefined)
    if (needed && resolved.values[s.key] === undefined) resolved.missing.push({ key: s.key, env: s.env, message: `set ${whereToSet(decl.id, s)}` })
  }

  return resolved
}

// fl0.yaml's half of an adapter's settings: every key but the secrets, nested as written, unknown keys refused.
export function settingsFileSchema(decl: AdapterSettings): z.ZodType {
  type Tree = { [key: string]: Tree | z.ZodType }
  const tree: Tree = {}
  for (const s of decl.settings.filter(s => !s.secret)) {
    const parts = s.key.split(".")
    let node = tree
    for (const part of parts.slice(0, -1)) node = (node[part] ??= {}) as Tree
    // fl0.yaml may write an id as a number; the adapter reads it as text.
    node[parts.at(-1)!] = z.preprocess(v => (typeof v === "number" || typeof v === "boolean" ? String(v) : v), s.schema).optional()
  }
  const build = (node: Tree): z.ZodType =>
    z.strictObject(Object.fromEntries(Object.entries(node).map(([k, v]) => [k, v instanceof z.ZodType ? v : build(v).optional()])))

  return build(tree)
}

// Hides every secret value, anything shaped like a GitHub token, and a URL's user and password, from text bound for a person.
export function redact(text: string, secrets: (string | undefined)[]): string {
  const hidden = secrets.filter((s): s is string => !!s && s.length >= 4).reduce((t, s) => t.split(s).join("[redacted]"), text)

  return hidden.replace(/\bgh[pousr]_[A-Za-z0-9]{8,}/g, "[redacted]").replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1[redacted]@")
}

// Whether a URL carries a user or password, which would then show in every error that names it.
export function hasCredentials(url: string): boolean {
  try {
    const u = new URL(url)

    return !!(u.username || u.password)
  } catch {
    return false
  }
}

export const CREDENTIALS_IN_URL = "carries a username or password; take them out and set the token or secret on its own"

// An http(s) address with no credentials in it.
export const httpUrl = z.url({ protocol: /^https?$/, error: "is not an http(s) URL" }).refine(url => !hasCredentials(url), CREDENTIALS_IN_URL)

// The secrets among resolved settings, for redact.
export const secretValues = (decl: AdapterSettings, resolved: ResolvedSettings) => decl.settings.filter(s => s.secret).map(s => resolved.values[s.key])

// A step of a check that failed, with what to do about it.
export class CheckProblem extends Error {
  constructor(message: string, readonly fix: string) {
    super(message)
  }
}

// Runs one step of a check; any failure becomes a CheckProblem with this step's fix, unless it already carries one.
export async function step<T>(fix: string, run: () => Promise<T> | T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof CheckProblem) throw error
    throw new CheckProblem((error as Error)?.message ?? String(error), fix)
  }
}

// Turns a check's steps into its answer without a secret; `secrets` is asked last, so it can hold ones learnt on the way.
export async function answer(secrets: () => (string | undefined)[], run: () => Promise<string>): Promise<CheckResult> {
  try {
    const message = await run()

    return { ok: true, message: redact(message, secrets()) }
  } catch (error) {
    const fix = error instanceof CheckProblem ? error.fix : "Check the adapter's settings and try again."

    return { ok: false, message: redact((error as Error)?.message ?? String(error), secrets()), fix: redact(fix, secrets()) }
  }
}

// The settings that are missing or invalid, or secrets written in fl0.yaml, as one problem; nothing when all is well.
export function settingsProblem(decl: AdapterSettings, resolved: ResolvedSettings): CheckProblem | undefined {
  if (resolved.misplaced.length) {
    const moves = resolved.misplaced.map(key => decl.settings.find(s => s.key === key)!).map(s => `Move ${s.key} out of fl0.yaml into .fl0/.env as ${s.env}, and replace it on the other side: fl0.yaml is committed.`)

    return new CheckProblem(`${decl.id}: ${resolved.misplaced.join(", ")} is a secret, written in fl0.yaml`, moves.join("\n"))
  }
  const problems = [...resolved.missing, ...resolved.invalid]
  if (!problems.length) return undefined
  const what = resolved.missing.length ? `${decl.id}: missing ${resolved.missing.map(m => m.key).join(", ")}` : `${decl.id}: ${resolved.invalid.map(i => i.message).join("; ")}`
  const fix = problems.map(p => {
    const s = decl.settings.find(x => x.key === p.key)!

    return `Set ${whereToSet(decl.id, s)}: ${s.description}`
  })

  return new CheckProblem(what, fix.join("\n"))
}

// `~/keys/app.pem` as fl0.yaml writes it, read from the home folder.
export const expandHome = (path: string) => (path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path)

// A URL as a person would recognise it, without any credentials or query it may carry.
export function shownUrl(url: string): string {
  try {
    const u = new URL(url)

    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`
  } catch {
    return "(not a URL)"
  }
}
