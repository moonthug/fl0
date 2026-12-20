import { FlowVersions, openDb } from "@fl0/db"
import { diffFlows } from "@fl0/graph"
import { adapters } from "../../adapters.ts"
import { formatFlowDiff, resolveSide, type FormatOptions } from "../../flow-diff.ts"
import { describeFlows } from "../../flows.ts"
import { dbOptions, dbPath } from "../../paths.ts"
import { exits, type CliCommand } from "../command.ts"
import { cwd, flowEntries, folder } from "../context.ts"

// fl0 flows [flows/*.json]: lists each flow with its triggers, and exits 0 even for invalid ones because listing isn't validating.
async function flows(files: string[]): Promise<number> {
  const entries = await flowEntries(files)

  for (const line of describeFlows(entries, adapters)) console.log(line)

  return 0
}

// fl0 flows diff <id> <a> [b]: exits 0 whether or not they differ, as a difference is an answer, not a failure.
async function diff(id: string, a: string, b: string | undefined, opts: FormatOptions & { json?: boolean }): Promise<number> {
  const deps = { versions: new FlowVersions(openDb(dbPath, dbOptions)), folder, cwd }
  const sides = [await resolveSide(a, id, deps), await resolveSide(b, id, deps)]

  for (const side of sides) {
    if (!side.ok) {
      console.log(side.message)

      return 1
    }
  }
  const [before, after] = sides.map(s => (s.ok ? s.side : undefined!))
  const result = diffFlows(before!.flow, after!.flow)

  if (opts.json) console.log(JSON.stringify(result, null, 2))
  else for (const line of formatFlowDiff(id, before!, after!, result, opts)) console.log(line)

  return 0
}

export const flowsCommand: CliCommand = {
  name: "flows",
  similar: ["list", "ls"],
  register: program => {
    const command = program.command("flows")
      .description("list each Flow with its triggers")
      .argument("[files...]", "Flow files; every Flow in the folder when none is named")
      .action(exits(flows))

    command.command("diff")
      .description("show what changed between two versions of a Flow, Node by Node")
      .argument("<id>", "the Flow's id")
      .argument("<a>", "a version, such as 17, or a path to a Flow file")
      .argument("[b]", "a version or a path; the Flow's file as it is now when left out")
      .option("--prompts", "print each changed text field as a unified diff")
      .option("--layout", "list the Nodes that moved")
      .option("--json", "print the diff as JSON")
      .action(exits(diff))

    return command
  },
}
