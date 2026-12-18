import type { Command } from "commander"

// One fl0 command: it adds itself to the program with its arguments, options and one-line description.
export interface CliCommand {
  name: string
  // Words someone may type for this command, so an unknown one can point here, as `fl0 logs` points to runs.
  similar?: string[]
  register(program: Command): Command
}

// Ends the process with the command's exit code, since open databases and watchers would otherwise keep it alive.
export const exits = <A extends unknown[]>(action: (...args: A) => Promise<number>) => async (...args: A): Promise<void> => {
  process.exit(await action(...args))
}
