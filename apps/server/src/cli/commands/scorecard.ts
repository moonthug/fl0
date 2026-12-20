import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { github } from "../../adapters.ts"
import { dbOptions, dbPath } from "../../paths.ts"
import { buildScorecard, finishedRunsOf, formatScorecard, nameGraphs, prStateFrom, scoreRun } from "../../scorecard.ts"
import { exits, type CliCommand } from "../command.ts"

// fl0 scorecard <flowId>: one row per Flow version, so a change to the Flow can be read against the version before it.
async function scorecard(flowId: string, options: { last?: string }): Promise<number> {
  const last = options.last === undefined ? undefined : Number(options.last)
  if (last !== undefined && !(Number.isInteger(last) && last > 0)) {
    console.log(`--last takes a positive whole number, not ${options.last}`)
    return 1
  }
  const db = openDb(dbPath, dbOptions)
  const log = new SqliteEventLog(db)
  const runs = finishedRunsOf(log.runs(), flowId, last)
  if (!runs.length) {
    console.log(`no finished runs of ${flowId}`)
    return 0
  }
  // Named as the canvas names them, so fl0 scorecard and the Versions tab show the same rows.
  const scored = nameGraphs(runs.map(run => scoreRun(run, log.read(run.id))), new FlowVersions(db).list(flowId))
  const rows = await buildScorecard(scored, prStateFrom(github.ops.readPullRequest))
  for (const line of formatScorecard(rows)) console.log(line)

  return 0
}

export const scorecardCommand: CliCommand = {
  name: "scorecard",
  similar: ["eval", "evals", "compare", "stats"],
  register: program => program.command("scorecard")
    .description("compare a Flow's versions by how Runs ended")
    .argument("<flowId>", "the Flow whose finished Runs to score")
    .option("--last <n>", "score only the newest n finished Runs")
    .action(exits(scorecard)),
}
