import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

type Env = Record<string, string | undefined>

export interface Project {
  up(network?: boolean): Promise<string>
  down(): Promise<string>
}

// The folder the session was started in, whatever folder Claude Code starts the MCP server from.
export const projectDir = (env: Env): string => env.CLAUDE_PROJECT_DIR?.trim() || process.cwd()

// Where `fl0 up` says this folder's server is. Undefined when it was never started here, or has been stopped.
export function projectUrl(dir: string): string | undefined {
  try {
    const { apiUrl, pids } = JSON.parse(readFileSync(join(dir, ".fl0/server.json"), "utf8")) as { apiUrl?: string; pids?: number[] }

    return pids?.length ? apiUrl : undefined
  } catch {
    return undefined
  }
}

// Runs the fl0 CLI beside this plugin in the same checkout, for the session's folder.
export function createProject(dir: string, server = fileURLToPath(new URL("../../server", import.meta.url))): Project {
  const fl0 = (...args: string[]) => new Promise<string>((done, fail) => {
    execFile(join(server, "node_modules/.bin/tsx"), [join(server, "src/cli.ts"), ...args], { cwd: dir, env: { ...process.env, FL0_CWD: dir } }, (err, stdout, stderr) => {
      if (err) fail(new Error(stdout.trim() || stderr.trim() || err.message))
      else done(stdout.trim())
    })
  })

  return { up: network => fl0("up", ...(network ? ["--host"] : [])), down: () => fl0("down") }
}
