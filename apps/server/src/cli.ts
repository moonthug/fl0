import { resolve } from "node:path"
import { AgentExecutor, Engine, FlowWorkspaces, GitWorktrees, SharedFolder, SkillLibrary, basicExecutors } from "@fl0/engine"
import { SqliteEventLog, openDb } from "@fl0/db"
import { FlowFolder } from "./flows.ts"
import { dbPath, flowsDir, libraryDir, repoRoot, worktreesDir } from "./paths.ts"
import { printEvent } from "./run-printer.ts"

const cwd = process.env.INIT_CWD ?? process.cwd()
const library = new SkillLibrary(libraryDir)
const folder = new FlowFolder(flowsDir, () => library.names(repoRoot))

async function validate(files: string[]) {
  const entries = files.length ? await Promise.all(files.map(f => folder.load(resolve(cwd, f)))) : await folder.list()

  for (const entry of entries) {
    if (entry.ok) {
      console.log(`✓ ${entry.id}`)
      continue
    }

    console.log(`✗ ${entry.id}`)
    for (const issue of entry.issues) console.log(`    ${issue.path || "(root)"}: ${issue.message}`)
  }

  return entries.every(e => e.ok) ? 0 : 1
}

// fl0 run <flow id or file> [key=value ...]; dotted keys nest, so issue.key=FL0-1 gives { issue: { key } }.
async function run([target, ...pairs]: string[]) {
  if (!target) return usage(1)

  const entry = target.endsWith(".json") ? await folder.load(resolve(cwd, target)) : await folder.get(target)
  if (!entry) {
    console.log(`no flow "${target}" in flows/`)

    return 1
  }
  if (!entry.ok) return validate([entry.file])

  const log = new SqliteEventLog(openDb(dbPath))
  const workspaces = new FlowWorkspaces({
    shared: new SharedFolder(repoRoot),
    worktree: new GitWorktrees({ repo: repoRoot, root: worktreesDir }),
  })
  const engine = new Engine({ log, executors: { ...basicExecutors, agent: new AgentExecutor({ library }) }, workspaces })
  const runId = engine.start(entry.flow, triggerFrom(pairs))

  for (const e of log.read(runId)) printEvent(e)
  log.subscribe(runId, printEvent)

  const controller = new AbortController()
  process.once("SIGINT", () => controller.abort())

  const outcome = await engine.run(runId, controller.signal)

  return outcome.status === "succeeded" ? 0 : 1
}

function triggerFrom(pairs: string[]) {
  const trigger: Record<string, unknown> = {}

  for (const pair of pairs) {
    const [path, ...rest] = pair.split("=")
    const keys = path!.split(".")
    let at = trigger
    for (const key of keys.slice(0, -1)) at = (at[key] ??= {}) as Record<string, unknown>
    at[keys.at(-1)!] = rest.join("=")
  }

  return trigger
}

function usage(code: number) {
  console.log("usage: pnpm fl0 validate [flows/*.json]\n       pnpm fl0 run <flow> [key=value ...]")

  return code
}

const commands: Record<string, (args: string[]) => Promise<number>> = { validate, run }
const [command, ...args] = process.argv.slice(2)
const handler = command ? commands[command] : undefined

process.exit(handler ? await handler(args) : usage(command ? 1 : 0))
