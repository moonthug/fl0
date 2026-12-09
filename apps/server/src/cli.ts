import { resolve } from "node:path"
import { FlowFolder } from "./flows.ts"
import { flowsDir } from "./paths.ts"

const [command, ...args] = process.argv.slice(2)

async function validate(files: string[]) {
  const folder = new FlowFolder(flowsDir)
  const entries = files.length
    ? await Promise.all(files.map(f => folder.load(resolve(process.env.INIT_CWD ?? process.cwd(), f))))
    : await folder.list()

  for (const entry of entries) {
    if (entry.ok) {
      console.log(`✓ ${entry.id}`)
      continue
    }

    console.log(`✗ ${entry.id}`)
    for (const issue of entry.issues) console.log(`    ${issue.path || "(root)"}: ${issue.message}`)
  }

  return entries.every(e => e.ok) ? 0 : 1
}

const commands: Record<string, (args: string[]) => Promise<number>> = { validate }

const run = command ? commands[command] : undefined
if (!run) {
  console.log("usage: pnpm fl0 validate [flows/*.json]")
  process.exit(command ? 1 : 0)
}

process.exit(await run(args))
