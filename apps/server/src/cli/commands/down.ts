import { config } from "../../config/load.ts"
import { Project } from "../../project.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd } from "../context.ts"

// fl0 down: stops what fl0 up started for this folder, and keeps its Flows, runs and ports.
async function down(): Promise<number> {
  try {
    const project = new Project(config.file ? config.folder! : cwd)
    console.log((await project.down()) ? `stopped fl0 for ${project.dir}` : `fl0 isn't running for ${project.dir}`)

    return 0
  } catch (err) {
    console.log((err as Error).message)

    return 1
  }
}

export const downCommand: CliCommand = {
  name: "down",
  similar: ["shutdown", "halt"],
  register: program => program.command("down")
    .description("stop the server and canvas for this folder")
    .action(exits(down)),
}
