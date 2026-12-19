import { join } from "node:path"
import { MoveRefused, moveDb } from "../../move-db.ts"
import { dbPath, fl0Home, workRepo } from "../../paths.ts"
import { exits, type CliCommand } from "../command.ts"

// fl0 move-db: copies the old shared database, or --from another, into this folder's own, with its Runs and trigger memory.
async function move({ from = join(fl0Home, "fl0.db"), force = false }: { from?: string; force?: boolean }): Promise<number> {
  try {
    const moved = moveDb({ from, to: dbPath, folder: workRepo, force })
    if (moved.stale) console.log(`kept the database that was here as ${moved.stale}`)
    console.log(`moved ${moved.runs} Run${moved.runs === 1 ? "" : "s"} from ${from} into ${moved.to}; ${from} is left as it was`)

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
    .description("copy the old shared database into this folder's")
    .option("--from <path>", "the database to copy, ~/.fl0/fl0.db unless given")
    .option("--force", "move over a database that already has Runs, keeping it aside as a .stale file")
    .action(exits(move)),
}
