import { resolve } from "node:path"
import { browse, loadSteps } from "../../browse.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd } from "../context.ts"

// fl0 browse <steps.mjs> [out-dir]: starts this checkout's app on free ports and runs the steps' default export against it.
async function browseSteps(file: string, out = resolve(cwd, "screenshots")): Promise<number> {
  const { shots, errors } = await browse(await loadSteps(resolve(cwd, file)), resolve(cwd, out))
  for (const shot of shots) console.log(`screenshot ${shot}`)
  for (const error of errors) console.log(`page error ${error}`)
  if (!errors.length) console.log("no page errors")

  return 0
}

export const browseCommand: CliCommand = {
  name: "browse",
  similar: ["screenshot", "chromium"],
  register: program => program.command("browse")
    .description("run browser steps against this checkout's app")
    .argument("<steps>", "a .mjs file whose default export is steps({ page, url, shot })")
    .argument("[outDir]", "where screenshots go; ./screenshots when left out")
    .action(exits(browseSteps)),
}
