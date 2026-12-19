import { InvalidArgumentError } from "commander"
import { userInfo } from "node:os"
import { SqliteEventLog, openDb } from "@fl0/db"
import { dbOptions, dbPath } from "../../paths.ts"
import { stopRun } from "../../stop.ts"
import { exits, type CliCommand } from "../command.ts"

// fl0 stop <runId> [--by name]: asks whichever process drives the run to stop it, or records it stopped when none does.
async function stop(runId: string, options: { by?: string }): Promise<number> {
  // Looked up only now: userInfo() throws for a user ID with no passwd entry, as in some containers.
  const by = options.by ?? userInfo().username
  const db = openDb(dbPath, dbOptions)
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

export const stopCommand: CliCommand = {
  name: "stop",
  similar: ["kill", "cancel", "abort"],
  register: program => program.command("stop")
    .description("stop one Run, whichever process drives it")
    .argument("<runId>", "the Run to stop, as fl0 runs lists it")
    .option("--by <name>", "who stopped it, recorded with the Run; your login name when left out", nonEmpty)
    .action(exits(stop)),
}

// A Run stopped by nobody in particular says nothing, so an empty name is refused as the old CLI did.
function nonEmpty(name: string): string {
  if (!name.trim()) throw new InvalidArgumentError("a name is needed")

  return name
}
