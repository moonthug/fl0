import { createInterface } from "node:readline/promises"
import { config } from "../../config/load.ts"
import { databaseOf, initFolder } from "../../init.ts"
import { MoveRefused, moveDb } from "../../move-db.ts"
import { fl0Home } from "../../paths.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd } from "../context.ts"

// fl0 init: makes this folder its own fl0, and offers to bring over the Runs of the old shared database.
async function init({ move = false }: { move?: boolean }): Promise<number> {
  const dir = config.file ? config.folder! : cwd
  try {
    const result = initFolder(dir, { home: fl0Home, move })
    for (const file of result.created) console.log(`wrote ${file}`)
    if (result.moved) console.log(`moved ${result.moved.runs} Runs into ${result.moved.to}`)
    if (!result.offer) return 0

    if (!process.stdin.isTTY) {
      console.log(`${result.offer} holds Runs from before each fl0 had its own database; to bring them here, run fl0 move-db --from ${result.offer}`)

      return 0
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout })
    const answer = await prompt.question(`Bring the Runs, questions and trigger memory in ${result.offer} into this folder? [y/N] `)
    prompt.close()
    if (!/^y/i.test(answer.trim())) return 0

    const moved = moveDb({ from: result.offer, to: databaseOf(dir), folder: dir })
    console.log(`moved ${moved.runs} Runs into ${moved.to}`)

    return 0
  } catch (err) {
    if (!(err instanceof MoveRefused)) throw err
    console.log(err.message)

    return 1
  }
}

export const initCommand: CliCommand = {
  name: "init",
  similar: ["setup", "create", "new"],
  register: program => program.command("init")
    .description("set this folder up as its own fl0")
    .option("--move", "bring over the old shared database's Runs without asking")
    .action(exits(init)),
}
