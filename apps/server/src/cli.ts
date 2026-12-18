// First, so fl0.yaml and .fl0/.env are in process.env before paths.ts and the adapters read it.
import { config, startedIn } from "./config/load.ts"
import { userInfo } from "node:os"
import { resolve } from "node:path"
import { FlowVersions, SqliteEventLog, TriggerSeen, openDb } from "@fl0/db"
import { SkillLibrary } from "@fl0/engine"
import { adapters } from "./adapters.ts"
import { browse, loadSteps } from "./browse.ts"
import { makeEngine } from "./engine.ts"
import { describeFlows, FlowFolder } from "./flows.ts"
import { dbPath, fl0Home, flowsDir, libraryDir, release, repoRoot, workRepo, worktreesDir } from "./paths.ts"
import { currentPinning, needsRelease } from "./pinning.ts"
import { Project } from "./project.ts"
import { launcherPath, Releases, toolPaths } from "./releases.ts"
import { printEvent } from "./run-printer.ts"
import { describeRuns } from "./runs-list.ts"
import { stopSignal } from "./signals.ts"
import { stopRun } from "./stop.ts"
import { startRun } from "./start-run.ts"
import { flowLoader, processWaits } from "./waiting.ts"
import { Watcher, engineRuns, startWatching, stopWatching } from "./watch.ts"

const cwd = startedIn
const library = new SkillLibrary(libraryDir)
const folder = new FlowFolder(flowsDir, () => library.names(workRepo), adapters)

async function validate(files: string[]) {
  const entries = files.length ? await Promise.all(files.map(f => folder.load(resolve(cwd, f)))) : await folder.list()

  for (const entry of entries) {
    if (entry.ok) {
      console.log(`✓ ${entry.id}`)
      // Warnings don't fail validation: the Flow still loads.
      for (const warning of entry.warnings ?? []) console.log(`    warning: ${warning.message}`)
      continue
    }

    console.log(`✗ ${entry.id}`)
    for (const issue of entry.issues) console.log(`    ${issue.path || "(root)"}: ${issue.message}`)
  }

  return entries.every(e => e.ok) ? 0 : 1
}

// fl0 flows [flows/*.json]: lists each flow with its triggers, and exits 0 even for invalid ones because listing isn't validating.
async function flows(files: string[]) {
  const entries = files.length ? await Promise.all(files.map(f => folder.load(resolve(cwd, f)))) : await folder.list()

  for (const line of describeFlows(entries, adapters)) console.log(line)

  return 0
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

  if (needsRelease(entry.flow, currentPinning())) {
    console.log(`${entry.id} works on this checkout's own repo, so run it from a pinned release:`)
    console.log(`  ${launcherPath(fl0Home)} run ${[target, ...pairs].join(" ")}`)
    console.log("Install one with `pnpm fl0 release <tag>`, or set FL0_UNPINNED=1 to run it from here anyway.")

    return 1
  }

  console.log(release ? `fl0 ${release} (pinned) working on ${workRepo}` : `fl0 from ${repoRoot} working on ${workRepo}`)
  const { engine, log, telemetry } = makeEngine(library)
  const versions = new FlowVersions(openDb(dbPath))
  const runId = startRun(engine, versions, entry.flow, triggerFrom(pairs))

  for (const e of log.read(runId)) printEvent(e)
  log.subscribe(runId, printEvent)

  // The run holds a lease, so fl0 stop can reach it and no other process takes it for dead.
  const waits = processWaits("run", openDb(dbPath), { engine, log, load: flowLoader(versions, folder) })
  const controller = new AbortController()
  const done = waits.track(runId, engine.run(runId, AbortSignal.any([controller.signal, waits.signal(runId)])))
  waits.start()
  void stopSignal().then(() => controller.abort("fl0 run stopped"))

  await done
  await waits.close("fl0 run stopped")
  // Batched spans are sent before the process exits.
  await telemetry?.shutdown()

  return log.runs().find(r => r.id === runId)?.status === "succeeded" ? 0 : 1
}

// fl0 watch [flows/*.json]: starts a run each time an adapter trigger fires or a cron trigger ticks, until SIGINT, SIGTERM or SIGHUP.
async function watch(files: string[]) {
  const entries = files.length ? await Promise.all(files.map(f => folder.load(resolve(cwd, f)))) : await folder.list()
  const flows = entries.flatMap(entry => {
    if (!entry.ok) {
      console.log(`✗ ${entry.id} is not valid, so it is not watched; see pnpm fl0 validate`)

      return []
    }
    if (needsRelease(entry.flow, currentPinning())) {
      console.log(`${entry.id} works on this checkout's own repo, so it is watched only from a pinned release`)

      return []
    }

    return [entry.flow]
  })

  console.log(`Claude settings: ${config.claudeConfigDir()}`)
  const { engine, log, telemetry } = makeEngine(library)
  // Each run is printed until it finishes: the ones it starts, and the ones it takes on, as after a restart.
  const follow = (runId: string) => {
    const unsubscribe = log.subscribe(runId, e => {
      printEvent(e)
      if (e.kind === "run.finished") unsubscribe()
    })
    for (const e of log.read(runId)) printEvent(e)
  }
  // Runs this watcher leaves waiting on a person stay its own while it runs, and are picked up again after a restart.
  const versions = new FlowVersions(openDb(dbPath))
  const waits = processWaits("watch", openDb(dbPath), { engine, log, load: flowLoader(versions, folder), follow })
  // What each trigger has fired for is kept in fl0.db, so what arrived while nothing watched fires now.
  const seenDb = openDb(dbPath)
  const watcher = new Watcher({ flows, adapters, start: engineRuns(engine, waits, versions, follow), memory: scope => new TriggerSeen(seenDb, scope) })

  let count: number
  try {
    count = await startWatching(watcher, waits)
  } catch (err) {
    console.log((err as Error).message)
    await stopWatching(watcher, waits)

    return 1
  }
  if (count === 0) {
    console.log("no adapter or cron triggers to watch")

    return 0
  }

  console.log(release ? `fl0 ${release} (pinned) watching for ${workRepo}` : `fl0 from ${repoRoot} watching for ${workRepo}`)
  await stopSignal()
  const running = watcher.running()
  console.log(running.length ? `stopping; waiting for ${running.map(r => `${r.runId} (${r.subject})`).join(", ")}` : "stopping")
  await stopWatching(watcher, waits)
  await telemetry?.shutdown()

  return 0
}

// fl0 up: starts the server and web app for the folder it is run in, which keeps everything in its own .fl0/.
async function up(args: string[]) {
  const unknown = args.filter(a => a !== "--host")
  if (unknown.length) {
    console.log(`fl0 up takes only --host, not ${unknown.join(" ")}`)

    return 1
  }

  try {
    // In a folder with a fl0.yaml, from anywhere inside it.
    const project = new Project(config.file ? config.folder! : cwd)
    const { instance, started } = await project.up({ network: args.includes("--host") })
    console.log(`${started ? "fl0 is up" : "fl0 was already up"} for ${project.dir}`)
    for (const line of project.claudeSettings(instance)) console.log(line)
    console.log(`  canvas  ${instance.url}`)
    for (const url of instance.networkUrls ?? []) console.log(`          ${url}`)
    console.log(`  api     ${instance.apiUrl}`)
    console.log(`  files   ${project.home}`)
    if (project.shared) console.log(`  shares  ${project.shared.db} and ${project.shared.flows} with fl0 watch`)
    if (instance.network) console.log("anyone who can reach these addresses can use this fl0, and start Runs on this machine")

    return 0
  } catch (err) {
    console.log((err as Error).message)

    return 1
  }
}

// fl0 config: what is in force for this folder and where each value came from; secrets are masked.
async function configCommand() {
  const defaults = { FL0_REPO: workRepo, FL0_DB: dbPath, FL0_FLOWS: flowsDir, FL0_WORKTREES: worktreesDir }
  for (const line of config.describe(process.env, defaults)) console.log(line)

  return 0
}

// fl0 down: stops what fl0 up started for this folder, and keeps its Flows, runs and ports.
async function down() {
  try {
    const project = new Project(config.file ? config.folder! : cwd)
    console.log((await project.down()) ? `stopped fl0 for ${project.dir}` : `fl0 isn't running for ${project.dir}`)

    return 0
  } catch (err) {
    console.log((err as Error).message)

    return 1
  }
}

// fl0 runs: lists the runs in fl0.db, newest first, with any that went over budget marked.
async function runs() {
  const db = openDb(dbPath)
  for (const line of describeRuns(new SqliteEventLog(db).runs())) console.log(line)

  return 0
}

// fl0 stop <runId> [--by name]: asks whichever process drives the run to stop it, or records it stopped when none does.
async function stop(args: string[]) {
  const at = args.indexOf("--by")
  const by = at >= 0 ? args[at + 1] : userInfo().username
  const runId = args.find((_, i) => i !== at && i !== at + 1)
  if (!runId || !by) return usage(1)

  const db = openDb(dbPath)
  const stopped = stopRun(db, new SqliteEventLog(db), runId, by)
  switch (stopped.kind) {
    case "unknown":
      console.log(`no run ${runId} in ${dbPath}`)
      return 1
    case "finished":
      console.log(`run ${runId} already ${stopped.status}`)
      return 1
    case "asked":
      console.log(`asked ${stopped.owner} to stop run ${runId}`)
      return 0
    case "recorded":
      console.log(`nobody was driving run ${runId}; recorded it as stopped`)
      return 0
  }
}

// fl0 release <tag>: tags HEAD of the fl0 repo if needed, installs that tag in its own checkout, and pins it.
async function releaseCommand([tag]: string[]) {
  let releases: Releases
  try {
    releases = new Releases({ home: fl0Home, repo: workRepo, ...toolPaths() })
  } catch (err) {
    console.log((err as Error).message)

    return 1
  }
  if (!tag) {
    console.log(releases.pinned() ? `pinned: ${releases.pinned()}` : "no release pinned yet")

    return 0
  }

  console.log(`installing fl0 ${tag} from ${workRepo}; this runs pnpm install, typecheck and test in the release`)
  let result: { tagged: boolean; dir: string }
  try {
    result = releases.release(tag)
  } catch (err) {
    console.log((err as Error).message)

    return 1
  }
  const { tagged, dir } = result
  console.log(`${tagged ? "tagged" : "found tag"} ${tag} (local only, not pushed)`)
  console.log(`pinned ${tag} in ${dir}`)
  console.log(`the launcher runs pnpm ${releases.pnpm} with node ${releases.node}`)
  console.log(`run flows with: ${releases.launcher} run <flow> [key=value ...]`)

  return 0
}

// fl0 browse <steps.mjs> [out-dir]: starts this checkout's app on free ports and runs the steps' default export against it.
async function browseCommand([file, out = resolve(cwd, "screenshots")]: string[]) {
  if (!file) return usage(1)

  const { shots, errors } = await browse(await loadSteps(resolve(cwd, file)), resolve(cwd, out))
  for (const shot of shots) console.log(`screenshot ${shot}`)
  for (const error of errors) console.log(`page error ${error}`)
  if (!errors.length) console.log("no page errors")

  return 0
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
  console.log([
    "usage: pnpm fl0 up [--host]   start the server and canvas for this folder, with its own .fl0/; --host opens the canvas to the network",
    "       pnpm fl0 down   stop them",
    "       pnpm fl0 validate [flows/*.json]",
    "       pnpm fl0 flows [flows/*.json]   list each flow with its triggers",
    "       pnpm fl0 run <flow> [key=value ...]",
    "       pnpm fl0 runs   list runs, newest first, marking any that went over budget",
    "       pnpm fl0 watch [flows/*.json]   start a run each time an adapter trigger fires or a cron trigger ticks",
    "       pnpm fl0 stop <runId> [--by name]   stop one run, whichever process drives it",
    "       pnpm fl0 release [<tag>]   tag, install and pin a release; no tag shows the pinned one",
    "       pnpm fl0 browse <steps.mjs> [out-dir]   start the app and run steps({ page, url, shot }) in Chromium",
    "       pnpm fl0 config   show the settings in force for this folder and where each came from",
  ].join("\n"))

  return code
}

const commands: Record<string, (args: string[]) => Promise<number>> = { up, down, validate, flows, run, runs, watch, stop, release: releaseCommand, browse: browseCommand, config: configCommand }
const [command, ...args] = process.argv.slice(2)
const handler = command ? commands[command] : undefined

process.exit(handler ? await handler(args) : usage(command ? 1 : 0))
