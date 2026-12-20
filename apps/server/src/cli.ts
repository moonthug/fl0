// First, so fl0.yaml and .fl0/.env are in process.env before paths.ts and the adapters read it.
import "./config/load.ts"
import { DbOwnedElsewhere } from "@fl0/db"
import { browseCommand } from "./cli/commands/browse.ts"
import { configCommand } from "./cli/commands/config.ts"
import { downCommand } from "./cli/commands/down.ts"
import { flowsCommand } from "./cli/commands/flows.ts"
import { initCommand } from "./cli/commands/init.ts"
import { moveDbCommand } from "./cli/commands/move-db.ts"
import { releaseCommand } from "./cli/commands/release.ts"
import { replayCommand } from "./cli/commands/replay.ts"
import { scorecardCommand } from "./cli/commands/scorecard.ts"
import { runCommand } from "./cli/commands/run.ts"
import { runsCommand } from "./cli/commands/runs.ts"
import { stopCommand } from "./cli/commands/stop.ts"
import { limitCommand } from "./cli/commands/limit.ts"
import { retryCommand } from "./cli/commands/retry.ts"
import { upCommand } from "./cli/commands/up.ts"
import { validateCommand } from "./cli/commands/validate.ts"
import { watchCommand } from "./cli/commands/watch.ts"
import { buildProgram } from "./cli/program.ts"
import { release } from "./paths.ts"

// In the order fl0 --help lists them.
const commands = [initCommand, upCommand, downCommand, validateCommand, flowsCommand, runCommand, runsCommand, replayCommand, scorecardCommand, watchCommand, stopCommand, limitCommand, retryCommand, moveDbCommand, releaseCommand, browseCommand, configCommand]
const program = buildProgram(commands, release ?? "dev")

// With no command, the help is the answer, and not an error.
if (process.argv.length <= 2) program.help()
try {
  await program.parseAsync(process.argv)
} catch (err) {
  // A database another folder's fl0 owns is a refusal to read, not a crash to trace.
  if (!(err instanceof DbOwnedElsewhere)) throw err

  console.log(err.message)
  process.exit(1)
}
