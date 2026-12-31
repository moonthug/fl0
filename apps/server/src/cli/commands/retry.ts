import { userInfo } from "node:os"
import { FlowVersions, openDb } from "@fl0/db"
import { fl0 } from "../../adapters.ts"
import { config } from "../../config/load.ts"
import { makeEngine } from "../../engine.ts"
import { FlowSwitch } from "../../flow-switch.ts"
import { resolveRun } from "../../limits.ts"
import { dbOptions, dbPath } from "../../paths.ts"
import { formatRetry, retryRun } from "../../retry.ts"
import { printEvent } from "../../run-printer.ts"
import { stopSignal } from "../../signals.ts"
import { flowLoader, processWaits } from "../../waiting.ts"
import { exits, type CliCommand } from "../command.ts"
import { folder, library } from "../context.ts"
import { collect, limitsFrom, type LimitOptions } from "../limits.ts"

// fl0 retry <run> [--from node] [--budget N] [--node-budget id=N]... [--attempts id=N]...: carries a Run that didn't succeed on, in this process, to its end.
// Commander sets cache to false for --no-cache.
async function retry(ref: string, options: LimitOptions & { from?: string; by?: string; cache?: boolean }): Promise<number> {
  const { engine, log, telemetry, driveChildren } = makeEngine(library)
  const versions = new FlowVersions(openDb(dbPath, dbOptions))
  const load = flowLoader(versions, folder)
  fl0.switchWith(new FlowSwitch(openDb(dbPath, dbOptions), config.flowsOff))

  const resolved = resolveRun(log, ref)
  if (resolved.kind === "unknown") return fail(`no run ${ref} in ${dbPath}`)
  if (resolved.kind === "ambiguous") return fail(`${ref} names more than one run: ${resolved.matches.join(", ")}`)
  const { run } = resolved
  const flow = await load(run.flowId, run.flowVersion, run.id)
  if (!flow) return fail(`run ${ref}: ${run.flowId} v${run.flowVersion}, the Flow version it started on, can't be found`)
  const change = limitsFrom(flow, options)
  if ("error" in change) return fail(change.error)

  // Nobody holds a finished Run, so this process takes its lease and follows it to its end, as fl0 run does.
  const waits = processWaits("run", openDb(dbPath, dbOptions), { engine, log, load })
  driveChildren(waits)
  const seen = log.read(run.id).at(-1)?.seq ?? 0
  // Looked up only now: userInfo() throws for a user ID with no passwd entry, as in some containers.
  const retried = await retryRun(log, waits, load, run.id, { ...change.limits, ...(options.from && { from: options.from }), ...(options.cache === false && { noCache: true }), by: options.by ?? userInfo().username })
  if (retried.kind !== "retrying") {
    await waits.close()

    return fail(retried.kind === "refused" ? retried.reason : `no run ${ref} in ${dbPath}`)
  }

  console.log(formatRetry(retried))
  for (const e of log.read(run.id)) if (e.seq > seen) printEvent(e)
  log.subscribe(run.id, printEvent)
  waits.start()
  void stopSignal().then(() => waits.stop(run.id, "fl0 retry stopped"))

  await retried.done
  await waits.close("fl0 retry stopped")
  await telemetry?.shutdown()

  return log.runs().find(r => r.id === run.id)?.status === "succeeded" ? 0 : 1
}

function fail(message: string): number {
  console.error(message)

  return 1
}

export const retryCommand: CliCommand = {
  name: "retry",
  similar: ["rerun", "resume", "restart"],
  register: program => program.command("retry")
    .description("carry on a Run that didn't succeed")
    .argument("<runId>", "the Run, as fl0 runs lists it, or its first 8 characters")
    .option("--from <node>", "the Node to carry on from, which must have started in this Run; where the Run stopped when left out")
    .option("--budget <usd>", "the Run's budget in dollars from now on")
    .option("--node-budget <node=usd>", "an agent Node's budget in dollars, as build=8; give it once per Node", collect)
    .option("--attempts <node=n>", "how many times a Node with a retry policy may be tried, as build=5; give it once per Node", collect)
    .option("--no-cache", "run every gate and script Node's command from the retry on, even one with cache: \"tree\" whose result could be reused")
    .option("--by <name>", "who retried it, recorded with the Run; your login name when left out")
    .action(exits(retry)),
}
