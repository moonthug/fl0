import { config } from "../../config/load.ts"
import { Project } from "../../project.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd } from "../context.ts"

// fl0 up: starts the server and web app for the folder it is run in, which keeps everything in its own .fl0/.
async function up({ host = false }: { host?: boolean }): Promise<number> {
  try {
    // In a folder with a fl0.yaml, from anywhere inside it.
    const project = new Project(config.file ? config.folder! : cwd)
    const { instance, started } = await project.up({ network: host })
    console.log(`${started ? "fl0 is up" : "fl0 was already up"} for ${project.dir}`)
    for (const line of project.claudeSettings(instance)) console.log(line)
    console.log(`  canvas  ${instance.url}`)
    for (const url of instance.networkUrls ?? []) console.log(`          ${url}`)
    console.log(`  api     ${instance.apiUrl}`)
    console.log(`  files   ${project.home}`)
    if (project.shared) console.log(`  shares  ${project.shared.db} and ${project.shared.flows} with fl0 watch`)
    if (instance.network) console.log("anyone who can reach these addresses can use this fl0, and start Runs on this machine")

    return 0
  } catch (err) {
    console.log((err as Error).message)

    return 1
  }
}

export const upCommand: CliCommand = {
  name: "up",
  similar: ["start", "serve", "open"],
  register: program => program.command("up")
    .description("start the server and canvas for this folder")
    .option("--host", "open the canvas to the network")
    .action(exits(up)),
}
