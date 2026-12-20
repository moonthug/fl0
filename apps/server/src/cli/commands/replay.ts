import { resolve } from "node:path"
import { SqliteEventLog, openDb } from "@fl0/db"
import { endOf } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import { dbOptions, dbPath } from "../../paths.ts"
import { describeReplay, replayRun, retriedReason } from "../../replay.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd, folder } from "../context.ts"

// The Flow to replay through: the file --flow names, or the one in the Flows folder with this id.
async function flowFor(flowId: string, file?: string): Promise<Flow | undefined> {
  const entry = file ? await folder.load(resolve(cwd, file)) : await folder.get(flowId)
  if (entry?.ok) return entry.flow
  console.log(entry ? `${entry.file} is not a valid Flow; see pnpm fl0 validate` : `no Flow ${flowId} in the Flows folder; name its file with --flow`)

  return undefined
}

// fl0 replay <runId> | --all <flowId>: runs recorded outputs through the Flow as it stands, and exits 1 if a Run's path changes.
async function replay(runId: string | undefined, options: { flow?: string; all?: string }): Promise<number> {
  if ((runId === undefined) === (options.all === undefined)) {
    console.log("give a run id, or --all <flowId>, and not both")
    return 1
  }
  const log = new SqliteEventLog(openDb(dbPath, dbOptions))

  if (runId !== undefined) {
    const events = log.read(runId)
    const started = events.find(e => e.kind === "run.started")
    if (!started) {
      console.log(`no run ${runId} in ${dbPath}`)
      return 1
    }
    if (!endOf(events)) {
      console.log(`run ${runId} has not finished, so it has no path to compare yet`)
      return 1
    }
    if (events.some(e => e.kind === "run.retried")) {
      console.log(retriedReason(runId))
      return 1
    }
    const flow = await flowFor(started.flowId, options.flow)
    if (!flow) return 1

    const report = await replayRun(flow, events)
    for (const line of describeReplay(report)) console.log(line)

    return report.divergence ? 1 : 0
  }

  const flow = await flowFor(options.all!, options.flow)
  if (!flow) return 1
  // Oldest first, as the Runs happened.
  const finished = log.runs().filter(run => run.flowId === options.all && run.finishedAt).reverse()
  if (!finished.length) console.log(`no finished runs of ${options.all} in ${dbPath}`)

  let diverged = 0
  for (const run of finished) {
    const events = log.read(run.id)
    if (events.some(e => e.kind === "run.retried")) {
      console.log(`${run.id} skipped: retried`)
      continue
    }
    const report = await replayRun(flow, events)
    console.log(`${run.id} ${report.divergence ? `diverged: ${report.divergence}` : "same path"}`)
    // One table says where to look; the rest are a `fl0 replay <runId>` away.
    if (report.divergence && diverged++ === 0) for (const line of ["", ...describeReplay(report).slice(0, -2), ""]) console.log(line)
  }

  return diverged ? 1 : 0
}

export const replayCommand: CliCommand = {
  name: "replay",
  similar: ["rerun", "regress", "check"],
  register: program => program.command("replay")
    .description("replay a Run and say where its path changes")
    .argument("[runId]", "the Run to replay, as fl0 runs lists it")
    .option("--flow <path>", "the Flow file to replay through; the Run's own Flow in the Flows folder when left out")
    .option("--all <flowId>", "replay every finished Run of this Flow")
    .action(exits(replay)),
}
