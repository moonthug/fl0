import { spawnSync } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"
import { shellEnv, startedIn } from "../../config/load.ts"
import { clackPrompter, defaultsPrompter } from "../../init/prompter.ts"
import { checkAdapter } from "../../init/check.ts"
import { runInit, type InitDeps } from "../../init/run.ts"
import { fl0Home, repoRoot } from "../../paths.ts"
import { exits, type CliCommand } from "../command.ts"

function machine(): InitDeps {
  const env = shellEnv

  return {
    env,
    home: homedir(),
    which: tool => spawnSync("sh", ["-c", 'command -v "$1"', "sh", tool], { stdio: "ignore" }).status === 0,
    git: (args, cwd) => {
      const result = spawnSync("git", args, { cwd, encoding: "utf8" })

      return result.status === 0 ? result.stdout : undefined
    },
    check: checkAdapter,
    fl0Home,
    smokeFlow: join(repoRoot, "flows", "agent-smoke.json"),
  }
}

async function init(options: { yes?: boolean; adapter?: string }): Promise<number> {
  if (!options.yes && !process.stdin.isTTY) {
    console.log("fl0 init asks its questions in a terminal; in a script, use fl0 init --yes")
    return 1
  }

  const prompter = options.yes ? defaultsPrompter() : clackPrompter()
  // Ctrl-C between questions, where Clack isn't listening; files are written whole, so none is left half-written.
  process.once("SIGINT", () => {
    console.log("\nstopped")
    process.exit(130)
  })

  return runInit({ cwd: startedIn, prompter, deps: machine(), adapter: options.adapter })
}

export const initCommand: CliCommand = {
  name: "init",
  similar: ["setup", "configure"],
  register: program => program.command("init")
    .description("set this folder up for fl0")
    .option("-y, --yes", "take every default without asking, for scripts")
    .option("--adapter <id>", "go straight to one adapter's settings")
    .action(exits(init)),
}
