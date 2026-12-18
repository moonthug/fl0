import { Command } from "commander"
import type { CliCommand } from "./command.ts"
import { nearest } from "./suggest.ts"

// The fl0 command line: each command registers itself, and an unknown one is answered with the one most likely meant.
export function buildProgram(commands: CliCommand[], version: string): Command {
  const program = new Command("fl0")
    .description("Run Flows from the command line: start the canvas, validate, run and watch Flows, and list their Runs.")
    .version(version, "-V, --version", "print the release fl0 runs from, or dev")
  for (const command of commands) command.register(program)

  // commander suggests only close spellings, and `fl0 logs` should point to runs.
  program.on("command:*", ([name]: string[]) => {
    const meant = nearest(name!, commands)
    program.error(`error: unknown command '${name}'${meant ? `\n(Did you mean ${meant}?)` : ""}`)
  })

  return program
}
