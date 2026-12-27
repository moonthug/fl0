import { readCommand } from "./migrations.ts"
import { isNodeLike, scriptArgv, TS_FLAG, type Shell } from "./script-argv.ts"

type Read = { shell: Shell; script: string }

const ARGV_REF = /process\.argv\[(\d+)\]/g

// Reads a program back as a shell and script for the Inspector, ts included; kept out of the shipped migration, which never reads ts.
export function readScript(cmd: unknown): Read | null {
  if (!Array.isArray(cmd) || !cmd.every(part => typeof part === "string")) return null
  const parts = cmd as string[]
  const ts = parts[0] === "node" && parts[1] === TS_FLAG
  if (!ts) return readCommand(parts) ?? (parts[0] === "node" ? readNode("node", parts) : null)
  const [, , flag, script, ...rest] = parts
  // scriptArgv puts ts values after --, and only when there are some.
  if (rest.length > 0 && (rest[0] !== "--" || rest.length === 1)) return null
  const read = readCommand(["node", flag, script, ...rest.slice(1)])

  return read ? { ...read, shell: "ts" } : readNode("ts", parts)
}

// readCommand refuses a script that reads process.argv any other way; the Inspector takes it when scriptArgv gives back exactly this argv.
function readNode(shell: Shell, cmd: string[]): Read | null {
  if (!isNodeLike(shell)) return null
  const at = shell === "ts" ? 3 : 2
  const script = cmd[at]
  if (script === undefined || script.includes("{{")) return null
  const values = cmd.slice(shell === "ts" ? at + 2 : at + 1)
  const read = { shell, script: script.replace(ARGV_REF, (match, n: string) => (Number(n) >= 1 ? values[Number(n) - 1] ?? match : match)) }
  const argv = scriptArgv(read.shell, read.script)

  return argv.length === cmd.length && argv.every((part, i) => part === cmd[i]) ? read : null
}
