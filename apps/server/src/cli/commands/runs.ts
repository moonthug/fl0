import { SqliteEventLog, openDb } from "@fl0/db"
import { dbOptions, dbPath } from "../../paths.ts"
import { describeRuns } from "../../runs-list.ts"
import { exits, type CliCommand } from "../command.ts"

// fl0 runs: lists the runs in fl0.db, newest first, with any that went over budget marked.
async function runs(): Promise<number> {
  const db = openDb(dbPath, dbOptions)
  for (const line of describeRuns(new SqliteEventLog(db).runs())) console.log(line)

  return 0
}

export const runsCommand: CliCommand = {
  name: "runs",
  similar: ["logs", "log", "history", "ps", "status"],
  register: program => program.command("runs")
    .description("list Runs, newest first, marking any over budget")
    .action(exits(runs)),
}
