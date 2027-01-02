import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { github } from "../../adapters.ts"
import { dbOptions, dbPath } from "../../paths.ts"
import { formatReviewers, reviewersOf } from "../../reviewer-agreement.ts"
import { formatScorecard, prStateFrom, scorecardOf } from "../../scorecard.ts"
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
  // The fold the canvas calls too, so fl0 scorecard and the Versions tab show the same rows.
  const versions = new FlowVersions(db)
  const rows = await scorecardOf({ log, versions, flowId, ...(last !== undefined && { last }) }, prStateFrom(github.ops.readPullRequest))
  if (!rows.length) {
    console.log(`no finished runs of ${flowId}`)
    return 0
  }
  for (const line of formatScorecard(rows)) console.log(line)
  // The same fold the Flows page and the fl0 adapter's flowStats read.
  const reviewers = formatReviewers(reviewersOf(log, flowId, { graphOf: (id, version) => versions.get(id, version)?.flow, ...(last !== undefined && { last }) }))
  if (reviewers.length) console.log(["", ...reviewers].join("\n"))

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
