import { spawnSync } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"
import { shellEnv, startedIn } from "../../config/load.ts"
import { defaultsPrompter, ttyPrompter } from "../../init/prompter.ts"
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
    // The launcher sets FL0_REPO to the repo the release was cut from, whose Runs are in ~/.fl0/fl0.db.
    builtFrom: env.FL0_REPO ?? repoRoot,
    smokeFlow: join(repoRoot, "flows", "agent-smoke.json"),
  }
}

async function init(options: { yes?: boolean; adapter?: string }): Promise<number> {
  const prompter = options.yes ? defaultsPrompter() : ttyPrompter()
  // Ctrl-C under --yes or with piped input, where no raw terminal catches it; files are written whole, so none is left half-written.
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
    .description("set this folder up for fl0, by questions")
    .option("-y, --yes", "take every default without asking, for scripts")
    .option("--adapter <id>", "go straight to one adapter's settings")
    .action(exits(init)),
}
