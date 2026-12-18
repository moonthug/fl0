import { config } from "../../config/load.ts"
import { dbPath, flowsDir, workRepo, worktreesDir } from "../../paths.ts"
import { exits, type CliCommand } from "../command.ts"

// fl0 config: what is in force for this folder and where each value came from; secrets are masked.
async function showConfig(): Promise<number> {
  const defaults = { FL0_REPO: workRepo, FL0_DB: dbPath, FL0_FLOWS: flowsDir, FL0_WORKTREES: worktreesDir }
  for (const line of config.describe(process.env, defaults)) console.log(line)

  return 0
}

export const configCommand: CliCommand = {
  name: "config",
  similar: ["settings", "env"],
  register: program => program.command("config")
    .description("show each setting in force and where it came from")
    .action(exits(showConfig)),
}
