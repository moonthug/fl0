import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { styleText } from "node:util"
import { adapterSettings, whereToSet, type CheckResult, type Env, type Setting } from "@fl0/adapters"
import { findFolder, Fl0Config } from "../config/config.ts"
import { ConfigError } from "../config/errors.ts"
import { MoveRefused } from "../move-db.ts"
import { InitDraft, type Row } from "./draft.ts"
import { IGNORE_FL0, ignoreFl0, missingTools, previousDb, tilde, trackedSecretWarning, type Git } from "./plan.ts"
import { Interrupted, NoAnswer, STOPPED, type Option, type Prompter } from "./prompter.ts"

// What fl0 up will run with: the folder, and every variable the loader resolves from the shell, .fl0/.env and fl0.yaml.
export type CheckInput = { folder: string; env: Env }

// What init reads of the machine, passed in so tests can stand in for it.
export interface InitDeps {
  // The shell's environment, before any fl0.yaml or .fl0/.env is applied.
  env: Env
  home: string
  which(tool: string): boolean
  git: Git
  // The adapter built from the new settings, checked; undefined when it has no check.
  check(id: string, input: CheckInput): Promise<CheckResult | undefined>
  fl0Home: string
  smokeFlow: string
}

export interface InitOptions {
  cwd: string
  prompter: Prompter
  deps: InitDeps
  // Straight to one adapter's settings.
  adapter?: string
}

const WHY: Record<string, string> = {
  gh: "the GitHub adapter runs it for every call; install GitHub's CLI",
  git: "every Run works in a git worktree; install git",
  claude: "agent nodes run Claude Code; install it",
}

const nameOf = (id: string) => adapterSettings[id]!.name

// fl0 init: looks at the folder, the shell and Claude Code, asks only for what is missing, and writes nothing until told to.
export async function runInit(options: InitOptions): Promise<number> {
  const init = new Init(options)

  return init.run()
}

class Init {
  private readonly ui: Prompter
  private readonly deps: InitDeps
  private draft!: InitDraft
  private written = false

  constructor(private readonly options: InitOptions) {
    this.ui = options.prompter
    this.deps = options.deps
  }

  async run(): Promise<number> {
    const { adapter, cwd } = this.options
    if (adapter && !adapterSettings[adapter]) {
      this.ui.line("error", `no adapter ${adapter}; there are ${Object.keys(adapterSettings).join(", ")}`)
      return 1
    }

    try {
      this.ui.intro("fl0 init", tilde(resolve(cwd), this.deps.home))
      this.draft = new InitDraft(await this.chooseFolder(resolve(cwd)), this.deps)
      if (adapter) await this.setUp(adapter)
      else await this.review()
      await this.save()
      await this.finish(adapter ? [adapter] : this.draft.adapters)

      return 0
    } catch (err) {
      if (err instanceof Interrupted) {
        this.ui.outro(this.written ? STOPPED : "Stopped: nothing was changed.")
        return 130
      }
      if (err instanceof NoAnswer || err instanceof ConfigError) {
        this.ui.line("error", err.message)
        return 1
      }
      throw err
    }
  }

  // The folder every other command would use from here: the nearest one up with a fl0.yaml, unless this one is chosen.
  private async chooseFolder(cwd: string): Promise<string> {
    const above = findFolder(cwd)
    if (!above || above === cwd || !existsSync(join(above, "fl0.yaml"))) return cwd

    return this.ui.select("Folder to set up", [
      { value: above, label: tilde(above, this.deps.home), hint: "has a fl0.yaml" },
      { value: cwd, label: tilde(cwd, this.deps.home), hint: "here, with a fl0.yaml of its own" },
    ], above)
  }

  // Shows what it found, asks for what is missing, then waits for a yes.
  private async review(): Promise<void> {
    this.ui.note("Found", lines([this.draft.claudeRow(), ...Object.keys(adapterSettings).map(id => this.draft.row(id))]))
    for (const id of this.draft.adapters) await this.askMissing(id)

    const choice = await this.ui.select("Set up fl0 with these?", [
      { value: "yes", label: "Yes" },
      { value: "change", label: "Change something" },
      { value: "cancel", label: "Cancel" },
    ], "yes")
    if (choice === "cancel") throw new Interrupted()
    if (choice === "change") await this.menu()
  }

  private async menu(): Promise<void> {
    for (let at = "claude"; ; ) {
      const ids = Object.keys(adapterSettings)
      const rows = [this.draft.claudeRow(), ...ids.map(id => this.draft.row(id))]
      const labels = columns(rows)
      at = await this.ui.select("Settings", [
        ...["claude", ...ids].map((value, i) => ({ value, label: labels[i]! })),
        { value: "save", label: "Save and check" },
        { value: "cancel", label: "Cancel" },
      ], at)

      if (at === "cancel") throw new Interrupted()
      if (at === "save") {
        for (const id of this.draft.adapters) await this.askMissing(id)
        return
      }
      if (at === "claude") await this.pickClaude()
      else if (this.draft.isOn(at)) await this.edit(at)
      else {
        this.draft.turnOn(at)
        await this.askMissing(at)
      }
    }
  }

  private async pickClaude(): Promise<void> {
    const { draft } = this
    const options: Option[] = draft.claudeOptions().map(d => ({ value: d.shown, label: d.shown, hint: [d.current && "in this shell", !d.login && "no login"].filter(Boolean).join(", ") || undefined }))
    if (!options.some(o => o.value === draft.claudeDir)) options.push({ value: draft.claudeDir, label: draft.claudeDir })
    options.push({ value: "other", label: "Another folder" })

    const chosen = await this.ui.select("Claude settings folder", options, draft.claudeDir)
    draft.pickClaude(chosen === "other" ? await this.ui.ask("Folder path", { validate: v => (v ? undefined : "Type a path") }) : chosen)
  }

  // Straight to one adapter: what it is missing, then the rest of its settings.
  private async setUp(id: string): Promise<void> {
    this.draft.turnOn(id)
    await this.askMissing(id, true)
    if (this.ui.interactive) await this.edit(id, "Save and check")
  }

  // Every setting an adapter has, to change one at a time.
  private async edit(id: string, done = "Back"): Promise<void> {
    for (let at = "done"; ; ) {
      const settings = this.draft.settings(id)
      const width = Math.max(...settings.map(s => s.label.length))
      at = await this.ui.select(nameOf(id), [
        ...settings.map(s => ({ value: s.key, label: `${s.label.padEnd(width)}  ${styleText("dim", this.shown(id, s))}`, hint: this.draft.sharesApp(s) ? "for every folder on this machine" : s.hint })),
        { value: "off", label: `Turn ${nameOf(id)} off` },
        { value: "done", label: done },
      ], at)

      if (at === "off") this.draft.turnOff(id)
      if (at === "off" || at === "done") return
      await this.ask(id, settings.find(s => s.key === at)!)
    }
  }

  private shown(id: string, s: Setting): string {
    const value = this.draft.value(id, s)

    return value === undefined ? "not set" : s.secret ? "set" : value
  }

  // Asks for each value the adapter can't work without; an empty answer leaves it off, unless it was asked for by name.
  private async askMissing(id: string, required = false): Promise<void> {
    const { draft, ui } = this
    for (let s = draft.missing(id)[0]; s; s = draft.missing(id)[0]) {
      if (!ui.interactive) {
        // Nobody asked for an adapter init only found, so a script carries on without it.
        if (!draft.onlyFound(id)) throw new NoAnswer(`${nameOf(id)} ${s.label} needs a value: set ${whereToSet(id, s)}, or run fl0 init without --yes`)
        draft.turnOff(id)
        ui.line("info", `${nameOf(id)} is left off: it needs ${draft.missing(id).map(m => m.label).join(", ")}`)
        return
      }
      if (await this.ask(id, s, required ? "required" : "or-off")) continue
      draft.turnOff(id)
      ui.line("info", `${nameOf(id)} is off`)
      return
    }
  }

  // Returns whether there was an answer.
  private async ask(id: string, s: Setting, empty: "clears" | "or-off" | "required" = "clears"): Promise<boolean> {
    const { draft, ui } = this
    const question = `${nameOf(id)} ${s.label}`
    const hint = [s.hint, empty === "or-off" && `empty leaves ${nameOf(id)} off`].filter(Boolean).join(" · ")
    const validate = (v: string) => (v ? draft.problem(s, v) : empty === "required" ? `${s.label} needs a value` : undefined)
    const answer = s.secret ? await ui.secret(question, { hint, validate }) : await ui.ask(question, { hint, validate, initial: draft.value(id, s) })
    // An empty secret keeps the one there is, as it can't be shown to be kept.
    if (answer || (empty === "clears" && !s.secret)) draft.answer(id, s, answer)

    return answer !== ""
  }

  private async save(): Promise<void> {
    const { draft, ui, deps } = this
    const { folder, plan } = draft
    const inRepo = deps.git(["rev-parse", "--show-toplevel"], folder) !== undefined
    const gitignore = join(folder, ".gitignore")
    if (existsSync(gitignore)) plan.gitignore = ignoreFl0(readFileSync(gitignore, "utf8"))
    else if (inRepo) plan.gitignore = IGNORE_FL0

    // A Flow to try, once: deleted later, it stays deleted.
    const smoke = join(draft.flowsDir, "agent-smoke.json")
    if (draft.isNew && !existsSync(smoke) && existsSync(deps.smokeFlow)) plan.smokeFlow = { from: deps.smokeFlow, to: smoke }

    // Where fl0 will keep its Runs: fl0.yaml's db, or the loader's default.
    const target = draft.path(draft.yaml.db ?? ".fl0/fl0.sqlite")
    const db = previousDb(folder, target, deps.fl0Home)
    if (db && (await ui.confirm(`Copy the Runs from ${db}?`, true))) plan.copyDb = { from: db, to: target }

    const added = ["fl0.yaml", ".fl0/", plan.gitignore !== undefined && ".gitignore", plan.smokeFlow && "the agent-smoke Flow"].filter(Boolean)
    let refused: MoveRefused | undefined
    try {
      draft.save()
    } catch (err) {
      // The files are written by now; only the old Runs are left behind, for when their database is free.
      if (!(err instanceof MoveRefused)) throw err
      refused = err
    }
    this.written = true
    ui.line("done", `Saved  ${styleText("dim", added.join(", "))}`)
    if (refused) ui.line("error", `${refused.message}\nThe rest is set up. When it is free, bring the Runs over with: fl0 move-db`)
  }

  private async finish(ids: string[]): Promise<void> {
    const { draft, ui, deps } = this
    const broken: string[] = []
    for (const id of ids.filter(draft.isOn)) if (!(await this.checkUntilRight(id))) broken.push(id)

    const tracked = draft.hasSecrets ? trackedSecretWarning(draft.folder, deps.git) : undefined
    for (const tool of missingTools(deps.which)) draft.warn(`${tool} is not on PATH: ${WHY[tool]}`)
    if (tracked) draft.warn(tracked)
    for (const warning of draft.warnings) ui.line("warn", draft.mask(warning))

    const [first] = broken
    if (first) ui.outro(`${styleText("yellow", `${broken.map(nameOf).join(" and ")} still to fix.`)} Then: ${styleText("cyan", `fl0 init --adapter ${first}`)}`)
    else ui.outro(`${styleText("green", "Ready.")} Start it with ${styleText("cyan", "fl0 up")}`)
  }

  // Checks an adapter, and again after each fix, until it works or the person moves on.
  private async checkUntilRight(id: string): Promise<boolean> {
    while (!(await this.check(id))) {
      if (!this.ui.interactive) return false
      const next = await this.ui.select(`${nameOf(id)} isn't working yet`, [
        { value: "again", label: "Check again" },
        { value: "change", label: "Change its settings" },
        { value: "leave", label: "Leave it for now" },
      ], "again")
      if (next === "leave") return false
      if (next === "again") continue

      await this.edit(id, "Save and check")
      if (this.draft.isOn(id)) await this.askMissing(id)
      this.draft.save()
      if (!this.draft.isOn(id)) return true
    }

    return true
  }

  private async check(id: string): Promise<boolean> {
    const { draft, ui, deps } = this
    const { folder } = draft
    const { env, home, fl0Home } = deps
    let loaded: Fl0Config
    try {
      loaded = Fl0Config.load({ cwd: folder, env, home, fl0Home })
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err
      ui.line("error", draft.mask(`${nameOf(id)}: ${err.message}`))
      return false
    }
    // Resolved as fl0 up resolves them: relative paths against the folder, the shell over .fl0/.env over fl0.yaml.
    const input = { folder, env: { ...env, ...Object.fromEntries(loaded.settings.map(s => [s.name, s.value])) } }
    const result = await ui.busy(`Checking ${nameOf(id)}`, () => deps.check(id, input))
    if (result?.ok) ui.line("done", `${nameOf(id)}  ${styleText("dim", draft.mask(result.message))}`)
    if (result && !result.ok) ui.line("error", draft.mask(`${result.message}\n${styleText("dim", result.fix)}`))

    return result?.ok ?? true
  }
}

const STATE = { ok: () => styleText("green", "✓"), missing: () => styleText("yellow", "!"), off: () => styleText("dim", "○") }

// Rows with their state's mark, for a list nobody picks from.
const lines = (rows: Row[]) => columns(rows).map((row, i) => `${STATE[rows[i]!.state]()} ${row}`)

function columns(rows: Row[]): string[] {
  const names = Math.max(...rows.map(r => r.name.length))
  const values = Math.max(...rows.filter(r => r.detail).map(r => r.value.length), 0)

  return rows.map(row => {
    const name = row.name.padEnd(names)
    if (row.state === "off") return styleText("dim", `${name}  ${row.value}`)
    const detail = row.detail ? `  ${styleText(row.state === "missing" ? "yellow" : "dim", row.detail)}` : ""

    return `${name}  ${row.detail ? row.value.padEnd(values) : row.value}${detail}`
  })
}
