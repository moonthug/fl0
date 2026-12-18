import { execFileSync, spawn } from "node:child_process"
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { networkInterfaces } from "node:os"
import { join, resolve } from "node:path"
import { ignoreLocalFiles } from "./config/gitignore.ts"
import { dbPath, fl0Home, flowsDir, repoRoot, workRepo, worktreesDir } from "./paths.ts"

// What .fl0/server.json holds: where this folder's server and web app are, and the processes to stop.
// network: the canvas also listens on every interface, at networkUrls; the server stays on this machine either way.
// claude: the Claude Code settings folder the server was started with, absent from a record made before it was kept.
export type Instance = { url: string; apiUrl: string; apiPort: number; webPort: number; pids: number[]; network?: boolean; networkUrls?: string[]; claude?: { configDir?: string } }

export type UpOptions = { network?: boolean }

// Where fl0's own commands (watch, run, runs) already keep things for the repo they work on.
export type Shared = { repo: string; db: string; flows: string; worktrees: string }

export type ProjectOptions = { root?: string; home?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; shared?: Shared }


// Set by the Claude Code session fl0 was started from: they'd make the server's own agents look like part of it.
const SESSION_ENV = /^(CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_SESSION_ID|CLAUDE_PROJECT_DIR|CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|INIT_CWD|FL0_CWD|FL0_URL)$/

// One folder's own fl0: its Flows, database, worktrees, server and web app, so several folders can each run one at once.
export class Project {
  readonly dir: string
  readonly home: string
  private readonly root: string
  private readonly env: NodeJS.ProcessEnv
  private readonly timeoutMs: number
  // Set when this folder is the repo fl0's watcher works on: its canvas then shows the watcher's Flows and Runs, not a set of its own.
  readonly shared?: Shared

  constructor(dir: string, { root = repoRoot, home = fl0Home, env = process.env, timeoutMs = 90_000, shared = SHARED }: ProjectOptions = {}) {
    this.dir = realpathSync(dir)
    this.home = join(this.dir, ".fl0")
    if (existsSync(shared.repo) && realpathSync(shared.repo) === this.dir) this.shared = shared
    this.root = root
    this.env = env
    this.timeoutMs = timeoutMs

    // ~/.fl0 is fl0's own folder, with the watcher's database in it.
    if (this.home === resolve(home)) throw new Error(`${this.home} is fl0's own folder, so fl0 can't be started for ${this.dir}; use a folder inside it`)
  }

  // Creates what is missing and touches nothing that is there. A new folder gets one small Flow to try.
  init(): void {
    ignoreLocalFiles(this.dir)

    // The shared repo keeps its Flows and worktrees where the watcher, or its fl0.yaml, has them.
    const flows = this.shared?.flows ?? join(this.home, "flows")
    const isNew = !existsSync(flows)

    mkdirSync(flows, { recursive: true })
    mkdirSync(this.shared?.worktrees ?? join(this.home, "worktrees"), { recursive: true })
    if (isNew) copyFileSync(join(this.root, "flows/agent-smoke.json"), join(flows, "agent-smoke.json"))
  }

  // Which Claude settings folder the running server uses: one already up keeps the folder it was started with.
  claudeSettings(instance: Instance): string[] {
    const named = (dir?: string) => dir ?? "~/.claude (Claude Code's default)"
    const now = this.env.CLAUDE_CONFIG_DIR
    if (!instance.claude) return ["Claude settings: not recorded by the fl0 that started it; run fl0 down, then fl0 up, to be sure"]

    const line = `Claude settings: ${named(instance.claude.configDir)}`
    if (instance.claude.configDir === now) return [line]

    return [line, `  this folder's settings now say ${named(now)}; run fl0 down, then fl0 up, to use them`]
  }

  async up({ network = false }: UpOptions = {}): Promise<{ instance: Instance; started: boolean }> {
    const last = this.read()
    if (last && !!last.network === network && (await this.isReady(last))) return { instance: last, started: false }

    // Half of it may still be up, such as a server whose web app died, or it listens where it was asked not to.
    if (last) await this.down()
    this.init()

    const apiPort = await portFrom(last?.apiPort)
    const webPort = await portFrom(last?.webPort, apiPort)
    const env = this.serverEnv(apiPort)
    const pids = [
      this.launch("apps/server", "tsx", ["src/server.ts"], env),
      this.launch("apps/web", "vite", ["--port", String(webPort), "--strictPort", "--bypass-lock", ...(network ? ["--host", "0.0.0.0"] : [])], env),
    ]
    const local: Instance = { url: `http://localhost:${webPort}`, apiUrl: `http://localhost:${apiPort}`, apiPort, webPort, pids, claude: { configDir: env.CLAUDE_CONFIG_DIR } }
    const instance = network ? { ...local, network, networkUrls: addresses().map(a => `http://${a}:${webPort}`) } : local
    writeFileSync(this.file, `${JSON.stringify(instance, null, 2)}\n`)

    const deadline = Date.now() + this.timeoutMs
    while (Date.now() < deadline) {
      if (await this.isReady(instance)) return { instance, started: true }
      if (!pids.every(isAlive)) break
      await pause(300)
    }

    await this.down()
    throw new Error(`fl0 did not start; the end of ${this.log}:\n${readFileSync(this.log, "utf8").slice(-2000)}`)
  }

  // Stops this folder's processes, and keeps its ports for next time. False when nothing was running.
  async down(): Promise<boolean> {
    const last = this.read()
    if (!last) return false

    // After a reboot the ids may belong to other programs, so only processes this fl0 started are stopped.
    const ours = last.pids.filter(pid => isAlive(pid) && this.owns(pid))
    for (const pid of ours) signal(pid, "SIGTERM")

    const deadline = Date.now() + 15_000
    while (ours.some(isAlive) && Date.now() < deadline) await pause(100)
    for (const pid of ours.filter(isAlive)) signal(pid, "SIGKILL")
    writeFileSync(this.file, `${JSON.stringify({ ...last, pids: [] }, null, 2)}\n`)

    return ours.length > 0
  }

  private get file(): string {
    return join(this.home, "server.json")
  }

  private get log(): string {
    return join(this.home, "server.log")
  }

  private read(): Instance | undefined {
    try {
      return JSON.parse(readFileSync(this.file, "utf8")) as Instance
    } catch {
      return undefined
    }
  }

  // Asked through the web app, so it covers both; and it must name this folder, since another fl0 may have taken the port.
  private async isReady({ url, pids }: Instance): Promise<boolean> {
    if (!pids.length) return false

    try {
      const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(3000) })

      return ((await res.json()) as { dir?: string }).dir === this.dir
    } catch {
      return false
    }
  }

  private serverEnv(apiPort: number): NodeJS.ProcessEnv {
    const inherited = Object.fromEntries(Object.entries(this.env).filter(([name]) => !SESSION_ENV.test(name)))

    return {
      ...inherited,
      // The server loads this folder's fl0.yaml and .fl0/.env, not those above the checkout it runs from.
      FL0_CWD: this.dir,
      FL0_HOST: "127.0.0.1",
      FL0_PORT: String(apiPort),
      FL0_REPO: this.dir,
      FL0_FLOWS: this.shared?.flows ?? join(this.home, "flows"),
      FL0_DB: this.shared?.db ?? join(this.home, "fl0.db"),
      FL0_WORKTREES: this.shared?.worktrees ?? join(this.home, "worktrees"),
    }
  }

  // Detached, so it outlives the session that started it, and leads a process group that down() can stop whole.
  private launch(app: string, bin: string, args: string[], env: NodeJS.ProcessEnv): number {
    const cwd = join(this.root, app)
    const log = openSync(this.log, "a")
    const child = spawn(join(cwd, "node_modules/.bin", bin), args, { cwd, env, detached: true, stdio: ["ignore", log, log] })
    closeSync(log)
    child.unref()
    // Without a listener a missing binary would crash the CLI before it can say what to do.
    child.once("error", () => {})
    if (child.pid === undefined) throw new Error(`can't start ${bin} in ${cwd}; run pnpm install in ${this.root}`)

    return child.pid
  }

  private owns(pid: number): boolean {
    try {
      return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(join(this.root, "apps/"))
    } catch {
      return false
    }
  }
}

const SHARED: Shared = { repo: workRepo, db: dbPath, flows: flowsDir, worktrees: worktreesDir }

// This machine's IPv4 addresses that other machines can reach it at, such as its LAN or VPN ones.
function addresses(): string[] {
  return Object.values(networkInterfaces()).flatMap(list => (list ?? []).filter(a => a.family === "IPv4" && !a.internal).map(a => a.address))
}

const pause = (ms: number) => new Promise(done => setTimeout(done, ms))

// The whole group: tsx and vite each start processes of their own.
function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(-pid, name)
  } catch {
    // It has already gone.
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}

// The port used last time when it's free, so a bookmark keeps working; otherwise one the OS picks.
async function portFrom(wanted = 0, taken?: number): Promise<number> {
  const port = await listenOn(wanted).catch(() => listenOn(0))

  return port === taken ? portFrom(0, taken) : port
}

function listenOn(port: number): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer()
    probe.once("error", fail)
    probe.listen(port, () => {
      const found = (probe.address() as { port: number }).port
      probe.close(() => done(found))
    })
  })
}
