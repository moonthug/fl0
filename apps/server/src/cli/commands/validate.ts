import { subflowProblems } from "@fl0/graph"
import { config } from "../../config/load.ts"
import { limitsProblems, offProblems } from "../../config/limits-problems.ts"
import { flowsDir } from "../../paths.ts"
import { exits, type CliCommand } from "../command.ts"
import { flowEntries } from "../context.ts"

// fl0 validate [flows/*.json]: checks each Flow and prints what is wrong with it; exits 1 if any is invalid.
export async function validate(files: string[]): Promise<number> {
  const entries = await flowEntries(files)

  for (const entry of entries) {
    if (entry.ok) {
      console.log(`✓ ${entry.id}`)
      // Warnings don't fail validation: the Flow still loads.
      for (const warning of entry.warnings ?? []) console.log(`    warning: ${warning.message}`)
      continue
    }

    console.log(`✗ ${entry.id}`)
    for (const issue of entry.issues) console.log(`    ${issue.path || "(root)"}: ${issue.message}`)
  }

  // fl0.yaml's limits and flows.off are checked against the whole folder, so only when no Flow is named.
  const flows = entries.flatMap(e => (e.ok ? [e.flow] : []))
  const problems = files.length ? [] : [...limitsProblems(config.limits, flows, flowsDir), ...offProblems(config.flowsOff, flows, flowsDir)]
  if (problems.length) {
    console.log("✗ fl0.yaml")
    for (const problem of problems) console.log(`    ${problem.path}: ${problem.message}`)
  }

  // A subflow node's child is another Flow, so it too is checked only across the whole folder.
  const subflows = files.length ? [] : subflowProblems(flows)
  if (subflows.length) {
    console.log("✗ subflows")
    for (const problem of subflows) console.log(`    ${problem.path}: ${problem.message}`)
  }

  return entries.every(e => e.ok) && !problems.length && !subflows.length ? 0 : 1
}

export const validateCommand: CliCommand = {
  name: "validate",
  similar: ["check", "lint"],
  register: program => program.command("validate")
    .description("check each Flow and say what is wrong with it")
    .argument("[files...]", "Flow files; every Flow in the folder when none is named")
    .action(exits(validate)),
}
