import { SqliteEventLog, openDb } from "@fl0/db"
import { github } from "../../adapters.ts"
import { dbOptions, dbPath } from "../../paths.ts"
import { buildScorecard, finishedRunsOf, formatScorecard, parsePrUrl, scoreRun, type PrOutcome } from "../../scorecard.ts"
import { exits, type CliCommand } from "../command.ts"

// What became of a PR, read from GitHub without waiting for it to work out whether the PR merges.
async function prState(url: string): Promise<PrOutcome | undefined> {
  const pr = parsePrUrl(url)
  const op = github.ops.readPullRequest
  if (!pr || !op) return undefined
  const { open, merged } = await op.run(op.input.parse({ ...pr, timeoutSec: 0 })) as { open: boolean; merged: boolean }

  return merged ? "merged" : open ? "open" : "closed"
}

// fl0 scorecard <flowId>: one row per Flow version, so a change to the Flow can be read against the version before it.
async function scorecard(flowId: string, options: { last?: string }): Promise<number> {
  const last = options.last === undefined ? undefined : Number(options.last)
  if (last !== undefined && !(Number.isInteger(last) && last > 0)) {
    console.log(`--last takes a positive whole number, not ${options.last}`)
    return 1
  }
  const log = new SqliteEventLog(openDb(dbPath, dbOptions))
  const runs = finishedRunsOf(log.runs(), flowId, last)
  if (!runs.length) {
    console.log(`no finished runs of ${flowId}`)
    return 0
  }
  const rows = await buildScorecard(runs.map(run => scoreRun(run, log.read(run.id))), prState)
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
