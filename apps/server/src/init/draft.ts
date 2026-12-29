import { existsSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { adapterSettings, flattenSettings, resolveSettings, type Setting } from "@fl0/adapters"
import { isMap, isScalar, parseDocument } from "yaml"
import { expandPath, isSecret } from "../config/config.ts"
import { parseDotenv } from "../config/dotenv.ts"
import { ConfigError } from "../config/errors.ts"
import { APP_ID, APP_KEY, MACHINE_FILE, readMachineApp, type MachineApp } from "../config/machine.ts"
import { applyPlan } from "./apply.ts"
import { claudeDirs, hasLogin, originRepo, tilde, yamlScalar, type ClaudeDir, type InitPlan } from "./plan.ts"
import type { InitDeps } from "./run.ts"

type Yaml = { claude?: { configDir?: string }; db?: string; flows?: string | { dir?: string }; adapters?: Record<string, unknown> }

// One line of what fl0 found.
export type Row = { state: "ok" | "missing" | "off"; name: string; value: string; detail?: string }

const isApp = (s: Setting) => s.env === APP_ID || s.env === APP_KEY

// A folder's settings as init found them, with a person's changes on top; files change only on save().
export class InitDraft {
  readonly plan: InitPlan
  readonly warnings: string[] = []
  // Whether init is setting this folder up for the first time.
  readonly isNew: boolean
  private dotenv: Record<string, string>
  private machine?: MachineApp
  private claude?: string
  // By adapter and key; "" clears an optional setting.
  private readonly answers = new Map<string, string>()
  private readonly on: Set<string>
  // Turned on because init found the service, not because anyone set it up.
  private readonly found = new Set<string>()
  private readonly secrets = new Set<string>()
  private readonly origin?: string

  constructor(readonly folder: string, private readonly deps: InitDeps) {
    const file = join(folder, "fl0.yaml")
    this.isNew = !existsSync(file)
    const source = this.isNew ? "" : readFileSync(file, "utf8")
    const doc = parseDocument(source)
    const [error] = doc.errors
    // The parser's own message quotes the line, which may hold a secret.
    if (error) throw new ConfigError(`fl0.yaml line ${error.linePos?.[0].line ?? "?"}: not valid YAML (${error.code}); fix it, then run fl0 init again`)

    this.plan = { folder, yaml: doc, yamlExists: !this.isNew, yamlChanged: false, yamlSource: source, splices: [], structural: false, env: {}, envRemove: [] }
    this.dotenv = readDotenv(this.envFile)
    this.machine = readMachineApp(deps.fl0Home)
    this.origin = originRepo(folder, deps.git)
    for (const [name, value] of Object.entries({ ...this.dotenv, ...deps.env })) if (value && isSecret(name)) this.secrets.add(value)
    this.on = this.startsOn()
  }

  private get envFile(): string {
    return join(this.folder, ".fl0/.env")
  }

  get yaml(): Yaml {
    return (this.plan.yaml.toJS() ?? {}) as Yaml
  }

  get flowsDir(): string {
    const { flows } = this.yaml

    return this.path((typeof flows === "string" ? flows : flows?.dir) ?? ".fl0/flows")
  }

  get hasSecrets(): boolean {
    return Object.keys(this.dotenv).some(isSecret)
  }

  path = (value: string) => expandPath(value, this.folder, this.deps.home)

  // Text for the screen, with every secret seen so far masked.
  mask = (text: string) => [...this.secrets].filter(s => s.length >= 4).reduce((t, s) => t.split(s).join("****"), text)

  warn(warning: string): void {
    if (!this.warnings.includes(warning)) this.warnings.push(warning)
  }

  // Adapters

  // An adapter already set up, in fl0.yaml or by FL0_* variables, and in a new folder the ones it finds.
  private startsOn(): Set<string> {
    const written = Object.keys(this.yaml.adapters ?? {})
    const setUp = Object.values(adapterSettings).filter(d => written.includes(d.id) || d.settings.some(s => s.env && (this.deps.env[s.env] || this.dotenv[s.env]))).map(d => d.id)
    if (this.isNew) {
      if (this.origin && !setUp.includes("github")) this.found.add("github")
      if (this.claudeServer() && !setUp.includes("itsaplan")) this.found.add("itsaplan")
    }

    return new Set([...setUp, ...this.found])
  }

  get adapters(): string[] {
    return Object.keys(adapterSettings).filter(id => this.on.has(id))
  }

  isOn = (id: string) => this.on.has(id)

  onlyFound = (id: string) => this.found.has(id)

  turnOn(id: string): void {
    this.on.add(id)
    this.found.delete(id)
  }

  turnOff(id: string): void {
    this.on.delete(id)
  }

  settings(id: string): Setting[] {
    return ordered(adapterSettings[id]!.settings.filter(s => s.offered !== false))
  }

  // What the adapter can't work without and nothing gives, or gives wrongly.
  missing(id: string): Setting[] {
    const settings = this.settings(id)
    const value = (key: string) => this.value(id, settings.find(s => s.key === key)!)
    const needed = new Set(settings.filter(s => s.required).map(s => s.key))
    for (const s of settings) if (value(s.key)) for (const key of s.with ?? []) needed.add(key)
    // fl0 acts on GitHub only as its App (ADR 0004).
    if (id === "github") for (const key of ["repo", "app.id", "app.keyFile"]) needed.add(key)
    if (id === "itsaplan" && (value("url") || !this.claudeServer())) for (const key of ["url", "token"]) needed.add(key)

    return settings.filter(s => {
      const v = value(s.key)

      return v ? !s.schema.safeParse(v).success : needed.has(s.key)
    })
  }

  value(id: string, s: Setting): string | undefined {
    const answer = this.answers.get(`${id}.${s.key}`)
    if (answer) return answer
    const fromEnv = s.env ? this.deps.env[s.env] || this.dotenv[s.env] : undefined
    if (s.secret) return answer === "" ? undefined : (s.env && this.dotenv[s.env]) || fromEnv
    if (answer === "") return s.default

    return this.written(id, s) ?? fromEnv ?? (isApp(s) ? this.machineValue(s) : undefined) ?? (id === "github" && s.key === "repo" ? this.origin : undefined) ?? s.default
  }

  answer(id: string, s: Setting, value: string): void {
    if (s.secret && value) this.secrets.add(value)
    this.answers.set(`${id}.${s.key}`, value)
  }

  // Why a value won't do, or nothing.
  problem(s: Setting, value: string): string | undefined {
    const parsed = s.schema.safeParse(value)
    if (!parsed.success) return `${s.label} ${parsed.error.issues[0]?.message ?? "is not valid"}`
    if (s.key === "app.keyFile" && !existsSync(this.path(value))) return `No file at ${value}`

    return undefined
  }

  // Whether the App's settings go in the machine's file, not this folder's.
  sharesApp(s: Setting): boolean {
    return isApp(s) && !adapterSettings.github!.settings.filter(isApp).some(x => this.written("github", x) || this.dotenv[x.env!])
  }

  private written(id: string, s: Setting): string | undefined {
    return flattenSettings(this.yaml.adapters?.[id])[s.key]
  }

  private machineValue(s: Setting): string | undefined {
    return s.env === APP_ID ? this.machine?.id : this.machine?.keyFile
  }

  // The itsaplan MCP server Claude Code already has, which the adapter uses when it has no url of its own.
  private claudeServer(): string | undefined {
    const name = resolveSettings(adapterSettings.itsaplan!, this.yaml.adapters?.itsaplan, { ...this.dotenv, ...this.deps.env }).values.server!
    try {
      const url = JSON.parse(readFileSync(join(this.deps.home, ".claude.json"), "utf8")).mcpServers?.[this.answers.get("itsaplan.server") || name]?.url

      return typeof url === "string" ? url : undefined
    } catch {
      return undefined
    }
  }

  // Claude

  claudeOptions(): ClaudeDir[] {
    return claudeDirs(this.deps.home, this.deps.env)
  }

  get claudeDir(): string {
    return this.claude ?? this.yaml.claude?.configDir ?? this.claudeOptions().find(d => d.current)?.shown ?? "~/.claude"
  }

  pickClaude(dir: string): void {
    this.claude = tilde(this.path(dir), this.deps.home)
  }

  // Screen

  claudeRow(): Row {
    const login = hasLogin(this.path(this.claudeDir), this.deps.home)

    return { state: login ? "ok" : "missing", name: "Claude", value: this.claudeDir, detail: login ? undefined : "no login" }
  }

  row(id: string): Row {
    const { name } = adapterSettings[id]!
    if (!this.isOn(id)) return { state: "off", name, value: "off" }
    const missing = this.missing(id)
    const value = (key: string) => {
      const s = this.settings(id).find(s => s.key === key)

      return s && this.value(id, s)
    }
    const url = id === "itsaplan" ? (value("url") ?? this.claudeServer()) : value("url")
    const shown = id === "github" ? (value("repo") ?? "") : host(url)
    if (missing.length) return { state: "missing", name, value: shown, detail: `needs ${missing.map(s => s.label).join(", ")}` }

    return { state: "ok", name, value: shown, detail: id === "github" ? "as the fl0 App" : id === "itsaplan" && !value("url") ? "from Claude Code" : undefined }
  }

  // Files

  // Puts every setting where it belongs, and writes what changed; the draft then starts again from what is on disk.
  save(): void {
    this.settleClaude()
    for (const id of Object.keys(adapterSettings)) if (this.isOn(id)) this.settle(id)
    else this.remove(id)
    this.settleApp()

    try {
      applyPlan(this.plan)
    } finally {
      this.reload()
    }
  }

  private reload(): void {
    this.dotenv = readDotenv(this.envFile)
    this.machine = readMachineApp(this.deps.fl0Home)
    this.answers.clear()
    const file = join(this.folder, "fl0.yaml")
    if (!existsSync(file)) return
    const text = readFileSync(file, "utf8")
    Object.assign(this.plan, { yaml: parseDocument(text), yamlSource: text, splices: [], structural: false, yamlExists: true, yamlChanged: false, env: {}, envRemove: [], machineApp: undefined, gitignore: undefined, copyDb: undefined, smokeFlow: undefined })
  }

  private settleClaude(): void {
    const { env, home } = this.deps
    const chosen = this.claudeDir
    const full = this.path(chosen)
    // Claude Code's own default stays unwritten: CLAUDE_CONFIG_DIR=~/.claude points it at another account file and Keychain entry.
    if (full === join(home, ".claude") && !env.CLAUDE_CONFIG_DIR) this.removeYaml(["claude", "configDir"])
    else this.setYaml(["claude", "configDir"], chosen)
    if (env.CLAUDE_CONFIG_DIR && resolve(env.CLAUDE_CONFIG_DIR) !== full) this.shellWins("CLAUDE_CONFIG_DIR", "fl0.yaml", chosen)
    if (!hasLogin(full, home)) this.warn(`${chosen} has no login: run CLAUDE_CONFIG_DIR=${chosen} claude, then /login`)
  }

  private settle(id: string): void {
    for (const s of this.settings(id)) {
      if (this.sharesApp(s)) continue
      const value = this.value(id, s)
      const at = ["adapters", id, ...s.key.split(".")]
      const inFile = s.env !== undefined && this.dotenv[s.env] !== undefined

      if (s.secret) {
        if (value === undefined && inFile) this.plan.envRemove.push(s.env!)
        // From the shell into .fl0/.env too, so fl0 works without it.
        if (value !== undefined && value !== this.dotenv[s.env!]) this.plan.env[s.env!] = value
        if (value !== undefined && this.answers.has(`${id}.${s.key}`)) this.shellWins(s.env!, ".fl0/.env", value)
        continue
      }
      // The App's settings stay in the file the person put them in, unless they are changed.
      if (isApp(s) && inFile && !this.answers.has(`${id}.${s.key}`)) continue
      // .fl0/.env wins over fl0.yaml, so a line there would hide the answer: the value moves to fl0.yaml.
      if (inFile) this.plan.envRemove.push(s.env!)
      if (value === undefined || (value === s.default && this.answers.get(`${id}.${s.key}`) === "")) this.removeYaml(at)
      // A default nobody wrote down stays unwritten.
      else if (value !== s.default || this.written(id, s) !== undefined || inFile) this.setYaml(at, value)
      if (value !== undefined && s.env) this.shellWins(s.env, "fl0.yaml", value)
    }
    // With nothing to set, it still shows as set up next time.
    if (this.plan.yaml.getIn(["adapters", id]) == null) this.setYaml(["adapters", id], this.plan.yaml.createNode({}))
  }

  // The App is set once for every folder on the machine (ADR 0030), from what was typed or the shell's own variables.
  private settleApp(): void {
    const [id, key] = adapterSettings.github!.settings.filter(isApp) as [Setting, Setting]
    if (!this.isOn("github")) return
    const app = { id: this.value("github", id), keyFile: this.value("github", key) }
    if (!app.id || !app.keyFile) return

    const full = this.path(app.keyFile)
    if (isReadableByOthers(full)) this.warn(`${tilde(full, this.deps.home)} can be read by every account on this machine: chmod 600 ${tilde(full, this.deps.home)}`)
    if (!this.sharesApp(id)) return
    const typed = [id, key].some(s => this.answers.has(`github.${s.key}`))
    const next = { id: app.id, keyFile: tilde(full, this.deps.home) }
    if (typed) {
      this.shellWins(APP_ID, `~/.fl0/${MACHINE_FILE}`, next.id)
      if (this.deps.env[APP_KEY] && this.path(this.deps.env[APP_KEY]) !== full) this.shellWins(APP_KEY, `~/.fl0/${MACHINE_FILE}`, next.keyFile)
    }
    // A shell's App never replaces the machine's own; it only wins in that shell.
    if (this.machine && !typed) return
    if (next.id !== this.machine?.id || next.keyFile !== this.machine.keyFile) this.plan.machineApp = { file: join(this.deps.fl0Home, MACHINE_FILE), app: next }
  }

  // An adapter turned off goes, or fl0 up would keep using it and the next init find it again.
  private remove(id: string): void {
    const names = adapterSettings[id]!.settings.flatMap(s => (s.env ? [s.env] : []))
    this.removeYaml(["adapters", id])
    this.plan.envRemove.push(...names.filter(name => this.dotenv[name] !== undefined))
    for (const name of names.filter(n => this.deps.env[n])) this.warn(`${name} is set in the shell: unset it, or fl0 keeps using ${id} with it`)
  }

  // A variable set in the shell wins over what init writes, at check time and whenever fl0 runs from that shell.
  private shellWins(name: string, where: string, written: string): void {
    const value = this.deps.env[name]
    if (value === undefined || value === written) return
    this.warn(`${name} is set in the shell and wins over ${where}: unset it, or fl0 keeps using the shell's value`)
  }

  private setYaml(path: string[], value: unknown): void {
    const { plan } = this
    const current = plan.yaml.getIn(path)
    if (current !== undefined && typeof current !== "object" && String(current) === String(value)) return
    const node = plan.yaml.getIn(path, true)
    if (isScalar(node) && node.range && typeof value !== "object") plan.splices.push({ start: node.range[0], end: node.range[1], text: yamlScalar(value) })
    else plan.structural = true
    plan.yaml.setIn(path, value)
    plan.yamlChanged = true
  }

  // Takes a key out of fl0.yaml, with its section once that would be empty; comments above it move to the key after it.
  private removeYaml(path: string[]): void {
    const doc = this.plan.yaml
    if (!doc.hasIn(path)) return
    const parent = path.length > 1 ? doc.getIn(path.slice(0, -1), true) : undefined
    const at = isMap(parent) && parent.items.length === 1 ? path.slice(0, -1) : path
    const container = at.length === 1 ? doc.contents : doc.getIn(at.slice(0, -1), true)
    if (isMap(container)) {
      const i = container.items.findIndex(pair => isScalar(pair.key) && pair.key.value === at.at(-1))
      const key = container.items[i]?.key
      const next = container.items[i + 1]?.key
      const comment = isScalar(key) ? key.commentBefore : undefined
      if (comment && isScalar(next)) next.commentBefore = [comment, next.commentBefore].filter(Boolean).join("\n")
      else if (comment) doc.comment = [doc.comment, comment].filter(Boolean).join("\n")
    }
    doc.deleteIn(at)
    this.plan.structural = true
    this.plan.yamlChanged = true
  }
}

// Declared order, with the keys a setting needs straight after it.
function ordered(settings: Setting[]): Setting[] {
  const out: Setting[] = []
  const place = (s: Setting) => {
    if (out.includes(s)) return
    out.push(s)
    for (const key of s.with ?? []) {
      const other = settings.find(x => x.key === key)
      if (other) place(other)
    }
  }
  settings.forEach(place)

  return out
}

// A broken .env is the loader's to report; init only needs what it can read of it.
function readDotenv(file: string): Record<string, string> {
  try {
    return existsSync(file) ? parseDotenv(readFileSync(file, "utf8"), ".fl0/.env") : {}
  } catch {
    return {}
  }
}

function isReadableByOthers(file: string): boolean {
  try {
    return (statSync(file).mode & 0o044) !== 0
  } catch {
    return false
  }
}

function host(url: string | undefined): string {
  try {
    return url ? new URL(url).host : ""
  } catch {
    return ""
  }
}
