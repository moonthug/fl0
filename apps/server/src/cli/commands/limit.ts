import { userInfo } from "node:os"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { formatApplied, formatLimits, limitRun, readLimits, resolveRun } from "../../limits.ts"
import { dbOptions, dbPath } from "../../paths.ts"
import { flowLoader } from "../../waiting.ts"
import { exits, type CliCommand } from "../command.ts"
import { folder } from "../context.ts"
import { collect, limitsFrom, type LimitOptions } from "../limits.ts"

// fl0 limit <run> [--budget N] [--node-budget id=N]... [--attempts id=N]...: changes a going Run's limits, or shows those in force.
async function limit(ref: string, options: LimitOptions & { by?: string }): Promise<number> {
  const db = openDb(dbPath, dbOptions)
  const log = new SqliteEventLog(db)
  const load = flowLoader(new FlowVersions(db), folder)

  const resolved = resolveRun(log, ref)
  if (resolved.kind === "unknown") return fail(`no run ${ref} in ${dbPath}`)
  if (resolved.kind === "ambiguous") return fail(`${ref} names more than one run: ${resolved.matches.join(", ")}`)

  const asked = options.budget !== undefined || options.nodeBudget?.length || options.attempts?.length
  if (!asked) {
    const found = await readLimits(log, load, resolved.run.id)
    if (found.kind !== "found") return fail(`run ${ref}: ${found.kind === "refused" ? found.reason : found.kind}`)
    console.log(formatLimits(found.limits))

    return 0
  }

  const flow = await load(resolved.run.flowId, resolved.run.flowVersion, resolved.run.id, resolved.run.flowHash)
  if (!flow) return fail(`run ${ref}: ${resolved.run.flowId} v${resolved.run.flowVersion} can't be found`)
  const change = limitsFrom(flow, options)
  if ("error" in change) return fail(change.error)
  // Looked up only now: userInfo() throws for a user ID with no passwd entry, as in some containers.
  const limited = await limitRun(db, log, load, resolved.run.id, change.limits ?? {}, options.by ?? userInfo().username)
  switch (limited.kind) {
    case "applied":
      console.log(formatApplied(limited))
      return 0
    case "queued":
      console.log(`run ${limited.runId.slice(0, 8)}: asked ${limited.owner} to apply it`)
      return 0
    case "finished":
      return fail(`run ${ref} already ${limited.status}; fl0 retry runs it again`)
    case "refused":
      return fail(`run ${ref}: ${limited.reason}`)
    default:
      return fail(`no run ${ref} in ${dbPath}`)
  }
}

function fail(message: string): number {
  console.error(message)

  return 1
}

export const limitCommand: CliCommand = {
  name: "limit",
  similar: ["budget", "limits"],
  register: program => program.command("limit")
    .description("change or show a going Run's limits")
    .argument("<runId>", "the Run, as fl0 runs lists it, or its first 8 characters")
    .option("--budget <usd>", "the Run's budget in dollars")
    .option("--node-budget <node=usd>", "an agent Node's budget in dollars, as build=8; give it once per Node", collect)
    .option("--attempts <node=n>", "how many times a Node with a retry policy may be tried, as build=5; give it once per Node", collect)
    .option("--by <name>", "who changed them, recorded with the Run; your login name when left out")
    .action(exits(limit)),
}
