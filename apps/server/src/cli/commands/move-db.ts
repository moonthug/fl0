import { MoveRefused, moveDb, oldDatabase } from "../../move-db.ts"
import { dbPath, fl0Home, workRepo } from "../../paths.ts"
import { exits, type CliCommand } from "../command.ts"

// fl0 move-db: copies this folder's old database, or --from another, into its own, with its Runs and trigger memory.
async function move({ from, force = false }: { from?: string; force?: boolean }): Promise<number> {
  try {
    // Without --from, only where this folder's Runs really lived, so another folder's are never claimed here.
    const old = from === undefined ? oldDatabase(workRepo, fl0Home) : { from }
    if (old.from === undefined) {
      console.log(old.reason)

      return 1
    }

    const moved = moveDb({ from: old.from, to: dbPath, folder: workRepo, force })
    if (moved.claimed) {
      console.log(`${moved.to} and its ${moved.runs} Run${moved.runs === 1 ? "" : "s"} now belong to this folder`)

      return 0
    }
    if (moved.stale) console.log(`kept the database that was here as ${moved.stale}`)
    console.log(`moved ${moved.runs} Run${moved.runs === 1 ? "" : "s"} from ${old.from} into ${moved.to}; ${old.from} is left as it was`)

    return 0
  } catch (err) {
    if (!(err instanceof MoveRefused)) throw err
    console.log(err.message)

    return 1
  }
}

export const moveDbCommand: CliCommand = {
  name: "move-db",
  similar: ["migrate", "import", "move"],
  register: program => program.command("move-db")
    .description("copy this folder's old database into its own")
    .option("--from <path>", "the database to copy; unless given, ~/.fl0/fl0.db in the repo the old launcher sent it to, else .fl0/fl0.db; this folder's own database, to claim it after the folder was copied")
    .option("--force", "move over a database that already has Runs, keeping it aside as a .stale file; go ahead when lsof can't say whether a database is in use")
    .action(exits(move)),
}
