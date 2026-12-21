import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { adapterSettings, flattenSettings, type CheckResult, type Env, type Setting } from "@fl0/adapters"
import { isMap, isScalar, parseDocument } from "yaml"
import { expandPath, findFolder, Fl0Config, isSecret } from "../config/config.ts"
import { ConfigError } from "../config/errors.ts"
import { parseDotenv } from "../config/dotenv.ts"
import { MoveRefused } from "../move-db.ts"
import { applyPlan } from "./apply.ts"
import { claudeDirs, hasLogin, IGNORE_FL0, ignoreFl0, missingTools, originRepo, previousDb, tilde, trackedSecretWarning, yamlScalar, type Git, type InitPlan } from "./plan.ts"
import { Interrupted, NoAnswer, type Prompter } from "./prompter.ts"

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
  print?: (line: string) => void
}

const WHY: Record<string, string> = {
  gh: "the GitHub adapter runs it for every call; install GitHub's CLI",
  git: "every Run works in a git worktree; install git",
  claude: "agent nodes run Claude Code; install it",
}

// fl0 init: from an empty folder to a working fl0 by questions; nothing is written until every one is answered.
export async function runInit({ cwd, prompter, deps, adapter, print = console.log }: InitOptions): Promise<number> {
  const { env, home, git } = deps
  let folder: string
  try {
    folder = await chooseFolder(resolve(cwd), prompter)
  } catch (err) {
    if (!(err instanceof Interrupted)) throw err
    print("\nstopped: nothing was changed")
    return 130
  }
  const yamlFile = join(folder, "fl0.yaml")
  const envFile = join(folder, ".fl0/.env")
  const yamlExists = existsSync(yamlFile)
  const source = yamlExists ? readFileSync(yamlFile, "utf8") : ""
  let doc = parseDocument(source)
  const [error] = doc.errors
  if (error) {
    // The parser's own message quotes the line, which may hold a secret.
    print(`fl0.yaml line ${error.linePos?.[0].line ?? "?"}: not valid YAML (${error.code}); fix it, then run fl0 init again`)
    return 1
  }
  if (adapter && !adapterSettings[adapter]) {
    print(`no adapter ${adapter}; there are ${Object.keys(adapterSettings).join(", ")}`)
    return 1
  }

  let dotenv = readDotenv(envFile)
  const secrets = new Set<string>()
  // Every line goes through here, with any secret seen so far masked.
  const say = (line: string) => print([...secrets].filter(s => s.length >= 4).reduce((text, s) => text.split(s).join("****"), line))
  for (const [name, value] of Object.entries({ ...dotenv, ...env })) if (value && isSecret(name)) secrets.add(value)

  const plan: InitPlan = { folder, yaml: doc, yamlExists, yamlChanged: false, yamlSource: source, splices: [], structural: false, env: {}, envRemove: [] }
  const warnings = missingTools(deps.which).map(tool => `${tool} is not on PATH: ${WHY[tool]}`)
  const origin = originRepo(folder, git)
  const yamlJs = () => (doc.toJS() ?? {}) as { claude?: { configDir?: string }; db?: string; flows?: string | { dir?: string }; adapters?: Record<string, unknown> }
  const setYaml = (path: string[], value: unknown) => {
    const current = doc.getIn(path)
    if (current !== undefined && typeof current !== "object" && String(current) === String(value)) return
    const node = doc.getIn(path, true)
    if (isScalar(node) && node.range && typeof value !== "object") plan.splices.push({ start: node.range[0], end: node.range[1], text: yamlScalar(value) })
    else plan.structural = true
    doc.setIn(path, value)
    plan.yamlChanged = true
  }

  // A variable set in the shell wins over what init writes, at check time and whenever fl0 runs from that shell.
  function shellWins(name: string, where: string, written: string): void {
    const value = env[name]
    if (value === undefined || value === written) return
    const warning = `${name} is set in the shell and wins over ${where}: unset it, or fl0 keeps using the shell's value`
    say(`  ${warning}`)
    if (!warnings.includes(warning)) warnings.push(warning)
  }

  // Takes a key out of fl0.yaml, with its section once that would be empty; comments above it move to the key after it.
  function removeYaml(path: string[]): void {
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
    plan.structural = true
    plan.yamlChanged = true
  }

  async function chooseClaudeDir(): Promise<void> {
    const dirs = claudeDirs(home, env)
    const written = yamlJs().claude?.configDir
    const fallback = written ?? dirs.find(d => d.current)?.shown ?? "~/.claude"
    const options = dirs.map(d => ({ value: d.shown, label: `${d.shown}${d.current ? " (in this shell)" : ""}${d.login ? "" : " (no login)"}` }))
    if (!options.some(o => o.value === fallback)) options.push({ value: fallback, label: `${fallback} (in fl0.yaml)` })
    options.push({ value: "other", label: "another folder" })

    let [chosen = fallback] = await prompter.choose("Claude settings folder", options, { defaults: [fallback] })
    if (chosen === "other") chosen = tilde(expandPath(await prompter.ask("Claude settings folder path", { required: true }), folder, home), home)
    // Claude Code's own default stays unwritten: CLAUDE_CONFIG_DIR=~/.claude points it at another account file and Keychain entry.
    if (expandPath(chosen, folder, home) === join(home, ".claude") && !env.CLAUDE_CONFIG_DIR) removeYaml(["claude", "configDir"])
    else setYaml(["claude", "configDir"], chosen)
    if (env.CLAUDE_CONFIG_DIR && resolve(env.CLAUDE_CONFIG_DIR) !== expandPath(chosen, folder, home)) shellWins("CLAUDE_CONFIG_DIR", "fl0.yaml", chosen)
    if (!hasLogin(expandPath(chosen, folder, home), home)) warnings.push(`${chosen} has no login: run CLAUDE_CONFIG_DIR=${chosen} claude, then /login`)
  }

  // An adapter that was set up and is no longer picked goes, or fl0 up would keep using it and the next init pick it again.
  async function removeUnpicked(chosen: string[]): Promise<void> {
    for (const id of Object.keys(adapterSettings)) {
      if (chosen.includes(id)) continue
      const names = adapterSettings[id]!.settings.flatMap(s => (s.env ? [s.env] : []))
      const inFile = names.filter(name => dotenv[name] !== undefined)
      if (!doc.hasIn(["adapters", id]) && !inFile.length) continue
      if (!(await prompter.confirm(`Remove ${id}'s settings`, true))) continue
      removeYaml(["adapters", id])
      plan.envRemove.push(...inFile)
      for (const name of names.filter(n => env[n])) warnings.push(`${name} is set in the shell: unset it, or fl0 keeps using ${id} with it`)
    }
  }

  async function chooseAdapters(): Promise<string[]> {
    const ids = Object.keys(adapterSettings)
    const written = Object.keys(yamlJs().adapters ?? {})
    // An adapter already set up, in fl0.yaml or by FL0_* variables, is chosen unless unpicked.
    const defaults = ids.filter(id => written.includes(id) || adapterSettings[id]!.settings.some(s => s.env && (env[s.env] || dotenv[s.env])))
    const options = ids.map(id => ({ value: id, label: `${id}: ${adapterSettings[id]!.guide.summary}` }))

    return (await prompter.choose("Adapters", options, { multi: true, defaults })).filter(id => adapterSettings[id])
  }

  async function askAdapter(id: string): Promise<void> {
    const decl = adapterSettings[id]!
    const current = flattenSettings(yamlJs().adapters?.[id])
    say("")
    say(`${id}: ${decl.guide.summary}`)
    decl.guide.steps.forEach((step, i) => say(`  ${i + 1}. ${step.do}`))

    const values: Record<string, string> = {}
    for (const s of ordered(decl.settings)) {
      const required = s.required || decl.settings.some(other => other.with?.includes(s.key) && values[other.key] !== undefined)
      const value = s.secret ? await askSecret(id, s, required) : await askValue(id, s, current[s.key], required)
      if (value !== undefined) values[s.key] = value
    }
    // Chosen with nothing to set, it still shows as chosen next time.
    if (doc.getIn(["adapters", id]) == null) setYaml(["adapters", id], doc.createNode({}))
  }

  async function askValue(id: string, s: Setting, written: string | undefined, required: boolean): Promise<string | undefined> {
    const fromEnv = s.env ? env[s.env] || dotenv[s.env] : undefined
    const fallback = written ?? fromEnv ?? (id === "github" && s.key === "repo" ? origin : undefined) ?? s.default
    const question = `${id} ${s.key}`
    for (;;) {
      const answer = await prompter.ask(question, { default: fallback, help: [s.description, `e.g. ${s.example}`], required })
      if (!answer) {
        if (!required) return undefined
        if (!prompter.interactive) throw new NoAnswer(`${question} needs a value and has no default; run fl0 init without --yes`)
        say(`  ${s.key} needs a value`)
        continue
      }
      const parsed = s.schema.safeParse(answer)
      if (!parsed.success) {
        const problem = `${s.key} ${parsed.error.issues[0]?.message ?? "is not valid"}`
        if (!prompter.interactive) throw new NoAnswer(`${question}: ${problem}; run fl0 init without --yes`)
        say(`  ${problem}`)
        continue
      }
      // .fl0/.env wins over fl0.yaml, so a line there would hide the answer: the value moves to fl0.yaml.
      const inFile = s.env !== undefined && dotenv[s.env] !== undefined
      if (inFile && !plan.envRemove.includes(s.env!)) plan.envRemove.push(s.env!)
      // A default nobody wrote down stays unwritten.
      if (!(written === undefined && answer === s.default && !inFile)) {
        setYaml(["adapters", id, ...s.key.split(".")], answer)
        if (s.env) shellWins(s.env, "fl0.yaml", answer)
      }

      return answer
    }
  }

  async function askSecret(id: string, s: Setting, required: boolean): Promise<string | undefined> {
    const name = s.env!
    const inFile = plan.env[name] ?? dotenv[name]
    const inShell = env[name]
    const question = `${id} ${s.key}`
    for (;;) {
      const answer = await prompter.secret(question, { hasValue: !!(inFile || inShell), help: [s.description, `e.g. ${s.example}`], required })
      if (answer) {
        secrets.add(answer)
        const parsed = s.schema.safeParse(answer)
        if (!parsed.success) {
          say(`  ${s.key} ${parsed.error.issues[0]?.message ?? "is not valid"}`)
          continue
        }
        plan.env[name] = answer
        shellWins(name, ".fl0/.env", answer)

        return answer
      }
      if (inFile) return inFile
      // From the shell into .fl0/.env, so fl0 works without it.
      if (inShell) {
        plan.env[name] = inShell
        return inShell
      }
      if (!required) return undefined
      if (!prompter.interactive) throw new NoAnswer(`${question} needs a value and has no default; run fl0 init without --yes`)
      say(`  ${s.key} needs a value`)
    }
  }

  async function extras(): Promise<void> {
    const gitignore = join(folder, ".gitignore")
    if (existsSync(gitignore)) plan.gitignore = ignoreFl0(readFileSync(gitignore, "utf8"))
    else if (git(["rev-parse", "--show-toplevel"], folder) !== undefined && (await prompter.confirm("Create a .gitignore that keeps .fl0/ out of git, but for its Flows", true))) plan.gitignore = IGNORE_FL0

    // Where fl0 will keep its Runs: fl0.yaml's db, or the loader's default.
    const written = yamlJs().db
    const target = written ? expandPath(written, folder, home) : join(folder, ".fl0/fl0.sqlite")
    const db = previousDb(folder, target, deps.fl0Home)
    if (db && (await prompter.confirm(`Copy the Runs from ${db}`, true))) plan.copyDb = { from: db, to: target }

    const to = join(expandPath(flowsDir(yamlJs().flows), folder, home), "agent-smoke.json")
    if (!existsSync(to) && existsSync(deps.smokeFlow) && (await prompter.confirm("Add the agent-smoke Flow, a small one to try", true))) plan.smokeFlow = { from: deps.smokeFlow, to }
  }

  // Writes what the plan holds, then starts the next plan from what is now on disk.
  function write(): void {
    try {
      applyPlan(plan)
    } catch (err) {
      // The files are written by now; only the old Runs are left behind, for when their database is free.
      if (!(err instanceof MoveRefused)) throw err
      say(`✗ ${err.message}`)
      say("  The rest is set up. When it is free, bring the Runs over with: fl0 move-db")
    }
    dotenv = readDotenv(envFile)
    const text = readFileSync(yamlFile, "utf8")
    doc = parseDocument(text)
    Object.assign(plan, { yaml: doc, yamlSource: text, splices: [], structural: false, yamlExists: true, yamlChanged: false, env: {}, envRemove: [], gitignore: undefined, copyDb: undefined, smokeFlow: undefined })
  }

  async function check(id: string): Promise<boolean> {
    let loaded: Fl0Config
    try {
      loaded = Fl0Config.load({ cwd: folder, env, home })
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err
      say(`✗ ${id}: ${err.message}`)
      say("  Fix fl0.yaml or .fl0/.env as it says, then go round again.")

      return false
    }
    // Resolved as fl0 up resolves them: relative paths against the folder, the shell over .fl0/.env over fl0.yaml.
    const result = await deps.check(id, { folder, env: { ...env, ...Object.fromEntries(loaded.settings.map(s => [s.name, s.value])) } })
    if (!result) say(`- ${id}: nothing to check`)
    else if (result.ok) say(`✓ ${id}: ${result.message}`)
    else {
      say(`✗ ${id}: ${result.message}`)
      say(`  ${result.fix}`)
    }

    return result?.ok ?? true
  }

  let written = false
  try {
    if (!adapter) await chooseClaudeDir()
    const ids = adapter ? [adapter] : await chooseAdapters()
    if (!adapter) await removeUnpicked(ids)
    for (const id of ids) await askAdapter(id)
    if (!adapter) await extras()
    const smoke = plan.smokeFlow

    write()
    written = true

    say("")
    for (const id of ids) {
      while (!(await check(id)) && (await prompter.confirm(`Go round ${id} again`, prompter.interactive))) {
        await askAdapter(id)
        write()
      }
    }

    const warning = Object.keys(dotenv).some(isSecret) ? trackedSecretWarning(folder, git) : undefined
    if (warning) warnings.push(warning)
    if (warnings.length) {
      say("")
      for (const w of warnings) say(`! ${w}`)
    }

    say("")
    say(`fl0 is set up in ${folder}. Next:`)
    say("  fl0 up      start the server and canvas for this folder")
    say("  fl0 watch   start its Flows from their cron and adapter triggers")
    say("  fl0 config  see each setting in force and where it came from")
    if (smoke || existsSync(join(expandPath(flowsDir(yamlJs().flows), folder, home), "agent-smoke.json"))) say("  fl0 run agent-smoke   try a small Flow")

    return 0
  } catch (err) {
    if (err instanceof Interrupted) {
      say(written ? "\nstopped; what was written before stays as it was written" : "\nstopped: nothing was changed")
      return 130
    }
    if (err instanceof NoAnswer) {
      say(err.message)
      return 1
    }
    throw err
  }
}

// The folder every other command would use from here: the nearest one up with a fl0.yaml, unless this one is chosen.
async function chooseFolder(cwd: string, prompter: Prompter): Promise<string> {
  const above = findFolder(cwd)
  if (!above || above === cwd || !existsSync(join(above, "fl0.yaml"))) return cwd
  const options = [
    { value: above, label: `${above} (has a fl0.yaml)` },
    { value: cwd, label: `${cwd} (here; its fl0.yaml would be used in place of that one, for commands run inside it)` },
  ]
  const [chosen = above] = await prompter.choose("Folder to set up", options, { defaults: [above] })

  return chosen === cwd ? cwd : above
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

// fl0.yaml's flows is a path, or an object whose dir is one.
function flowsDir(flows: string | { dir?: string } | undefined): string {
  return (typeof flows === "string" ? flows : flows?.dir) ?? ".fl0/flows"
}
