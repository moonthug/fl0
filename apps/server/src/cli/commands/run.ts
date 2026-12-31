import { userInfo } from "node:os"
import { resolve } from "node:path"
import { FlowVersions, openDb } from "@fl0/db"
import { fl0 } from "../../adapters.ts"
import { config } from "../../config/load.ts"
import { makeEngine } from "../../engine.ts"
import { FlowSwitch } from "../../flow-switch.ts"
import { cantRunAlone } from "../../flows.ts"
import { dbOptions, dbPath, fl0Home, release, repoRoot, workRepo } from "../../paths.ts"
import { currentPinning, needsRelease } from "../../pinning.ts"
import { launcherPath } from "../../releases.ts"
import { printEvent } from "../../run-printer.ts"
import { stopSignal } from "../../signals.ts"
import { startRun } from "../../start-run.ts"
import { flowLoader, processWaits } from "../../waiting.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd, folder, library } from "../context.ts"
import { runTrigger } from "../trigger.ts"
import { collect, limitsFrom, runArgs, type LimitOptions } from "../limits.ts"
import { validate } from "./validate.ts"

// fl0 run <flow id or file> [key=value ...]; dotted keys nest, so issue.key=FL0-1 gives { issue: { key } }.
// Commander sets cache to false for --no-cache.
async function run(target: string, pairs: string[], options: LimitOptions & { cache?: boolean } = {}): Promise<number> {
  const entry = target.endsWith(".json") ? await folder.load(resolve(cwd, target)) : await folder.get(target)
  if (!entry) {
    console.log(`no flow "${target}" in flows/`)

    return 1
  }
  if (!entry.ok) return validate([entry.file])

  const alone = cantRunAlone(entry.flow)
  if (alone) {
    console.log(alone)

    return 1
  }

  const given = runTrigger(entry.flow, pairs)
  if ("error" in given) {
    console.log(given.error)

    return 1
  }

  const limits = limitsFrom(entry.flow, options)
  if ("error" in limits) {
    console.log(limits.error)

    return 1
  }

  if (needsRelease(entry.flow, currentPinning())) {
    console.log(`${entry.id} works on this checkout's own repo, so run it from a pinned release:`)
    console.log(`  ${launcherPath(fl0Home)} run ${[...(options.cache === false ? ["--no-cache"] : []), ...runArgs(target, pairs, options)].join(" ")}`)
    console.log("Install one with `pnpm fl0 release <tag>`, or set FL0_UNPINNED=1 to run it from here anyway.")

    return 1
  }

  console.log(release ? `fl0 ${release} (pinned) working on ${workRepo}` : `fl0 from ${repoRoot} working on ${workRepo}`)
  const { engine, log, telemetry, driveChildren } = makeEngine(library)
  const db = openDb(dbPath, dbOptions)
  const versions = new FlowVersions(db)
  const switches = new FlowSwitch(db, config.flowsOff)
  fl0.switchWith(switches)
  const runId = startRun(engine, versions, entry.flow, given.trigger, { log, limits: config.limits }, !switches.enabled(entry.flow.id), options.cache === false)
  // Logged after fl0.yaml's, so it wins field by field, and before the engine first reads the Run. userInfo() is looked up only now, as fl0 stop does.
  if (limits.limits) log.append({ kind: "run.limits", runId, ...limits.limits, by: userInfo().username })

  for (const e of log.read(runId)) printEvent(e)
  log.subscribe(runId, printEvent)

  // The run holds a lease, so fl0 stop can reach it and no other process takes it for dead.
  const waits = processWaits("run", openDb(dbPath, dbOptions), { engine, log, load: flowLoader(versions, folder) })
  driveChildren(waits)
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

export const runCommand: CliCommand = {
  name: "run",
  similar: ["exec", "trigger"],
  register: program => program.command("run")
    .description("start a Run of a Flow and follow it through")
    .argument("<flow>", "the Flow's id, or its .json file")
    .argument("[pairs...]", "trigger data as key=value, converted to the type the trigger declares for each input; dotted keys nest, so issue.key=PROJ-1 gives { issue: { key } }; a key starting with - goes after --, as in -- --dry=1")
    .option("--budget <usd>", "this Run's budget in dollars, in place of the Flow's policy.budgetUsd")
    .option("--node-budget <node=usd>", "an agent Node's budget in dollars for this Run, as build=8; give it once per Node", collect)
    .option("--attempts <node=n>", "how many times this Run may try a Node with a retry policy, the first try included, as build=5; give it once per Node", collect)
    .option("--no-cache", "run every gate and script Node's command, even one with cache: \"tree\" whose result could be reused")
    .action(exits(run)),
}
