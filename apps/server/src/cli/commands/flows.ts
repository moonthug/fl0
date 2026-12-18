import { adapters } from "../../adapters.ts"
import { describeFlows } from "../../flows.ts"
import { exits, type CliCommand } from "../command.ts"
import { flowEntries } from "../context.ts"

// fl0 flows [flows/*.json]: lists each flow with its triggers, and exits 0 even for invalid ones because listing isn't validating.
async function flows(files: string[]): Promise<number> {
  const entries = await flowEntries(files)

  for (const line of describeFlows(entries, adapters)) console.log(line)

  return 0
}

export const flowsCommand: CliCommand = {
  name: "flows",
  similar: ["list", "ls"],
  register: program => program.command("flows")
    .description("list each Flow with its triggers")
    .argument("[files...]", "Flow files; every Flow in the folder when none is named")
    .action(exits(flows)),
}
