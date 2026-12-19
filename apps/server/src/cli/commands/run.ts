import { resolve } from "node:path"
import { FlowVersions, openDb } from "@fl0/db"
import { makeEngine } from "../../engine.ts"
import { dbOptions, dbPath, fl0Home, release, repoRoot, workRepo } from "../../paths.ts"
import { currentPinning, needsRelease } from "../../pinning.ts"
import { launcherPath } from "../../releases.ts"
import { printEvent } from "../../run-printer.ts"
import { stopSignal } from "../../signals.ts"
import { startRun } from "../../start-run.ts"
import { flowLoader, processWaits } from "../../waiting.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd, folder, library } from "../context.ts"
import { validate } from "./validate.ts"

// fl0 run <flow id or file> [key=value ...]; dotted keys nest, so issue.key=FL0-1 gives { issue: { key } }.
async function run(target: string, pairs: string[]): Promise<number> {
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
  const versions = new FlowVersions(openDb(dbPath, dbOptions))
  const runId = startRun(engine, versions, entry.flow, triggerFrom(pairs))

  for (const e of log.read(runId)) printEvent(e)
  log.subscribe(runId, printEvent)

  // The run holds a lease, so fl0 stop can reach it and no other process takes it for dead.
  const waits = processWaits("run", openDb(dbPath, dbOptions), { engine, log, load: flowLoader(versions, folder) })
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

export const runCommand: CliCommand = {
  name: "run",
  similar: ["exec", "trigger"],
  register: program => program.command("run")
    .description("start one Run of a Flow and follow it to the end")
    .argument("<flow>", "the Flow's id, or its .json file")
    .argument("[pairs...]", "trigger data as key=value; dotted keys nest, so issue.key=PROJ-1 gives { issue: { key } }; a key starting with - goes after --, as in -- --dry=1")
    .action(exits(run)),
}
