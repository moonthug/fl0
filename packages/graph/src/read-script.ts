import { readCommand } from "./migrations.ts"
import { TS_FLAG, type Shell } from "./script-argv.ts"

// Reads a program back as a shell and script for the Inspector, ts included; kept out of the shipped migration, which never reads ts.
export function readScript(cmd: unknown): { shell: Shell; script: string } | null {
  if (!Array.isArray(cmd) || cmd[0] !== "node" || cmd[1] !== TS_FLAG) return readCommand(cmd)
  const [, , flag, script, ...rest] = cmd as string[]
  // scriptArgv puts ts values after --, and only when there are some.
  if (rest.length > 0 && (rest[0] !== "--" || rest.length === 1)) return null
  const read = readCommand(["node", flag, script, ...rest.slice(1)])

  return read && { ...read, shell: "ts" }
}
