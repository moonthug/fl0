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

  return entries.every(e => e.ok) ? 0 : 1
}

export const validateCommand: CliCommand = {
  name: "validate",
  similar: ["check", "lint"],
  register: program => program.command("validate")
    .description("check each Flow and say what is wrong with it")
    .argument("[files...]", "Flow files; every Flow in the folder when none is named")
    .action(exits(validate)),
}
