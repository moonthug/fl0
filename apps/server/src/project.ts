import { execFileSync, spawn } from "node:child_process"
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { networkInterfaces } from "node:os"
import { join, resolve } from "node:path"
import { ignoreLocalFiles } from "./config/gitignore.ts"
import { Fl0Config } from "./config/config.ts"
import { fl0Home, repoRoot } from "./paths.ts"
import { MANIFEST } from "./releases.ts"

// What .fl0/server.json holds: where this folder's server and web app are, and the processes to stop.
// network: the canvas also listens on every interface, at networkUrls; the server stays on this machine either way.
// claude: the Claude Code settings folder the server was started with, absent from a record made before it was kept.
export type Instance = { url: string; apiUrl: string; apiPort: number; webPort: number; pids: number[]; network?: boolean; networkUrls?: string[]; claude?: { configDir?: string } }

export type UpOptions = { network?: boolean }

export type ProjectOptions = { root?: string; home?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }


// Set by the Claude Code session fl0 was started from: they'd make the server's own agents look like part of it.
const SESSION_ENV = /^(CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_SESSION_ID|CLAUDE_PROJECT_DIR|CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|INIT_CWD|FL0_CWD|FL0_URL)$/

// The caller's own paths: the server resolves them from this folder's config, as its watcher does, so both see one database.
const FOLDER_ENV = /^(FL0_DB|FL0_FLOWS|FL0_WORKTREES)$/

// One folder's own fl0: its Flows, database, worktrees, server and web app, so several folders can each run one at once.
export class Project {
  readonly dir: string
  readonly home: string
  private readonly root: string
  private readonly env: NodeJS.ProcessEnv
  private readonly timeoutMs: number

  constructor(dir: string, { root = repoRoot, home = fl0Home, env = process.env, timeoutMs = 90_000 }: ProjectOptions = {}) {
    this.dir = realpathSync(dir)
    this.home = join(this.dir, ".fl0")
    this.root = root
    this.env = env
    this.timeoutMs = timeoutMs

    // ~/.fl0 is fl0's own folder, with the watcher's database in it.
    if (this.home === resolve(home)) throw new Error(`${this.home} is fl0's own folder, so fl0 can't be started for ${this.dir}; use a folder inside it`)
  }

  // Creates what is missing and touches nothing that is there. A new folder gets one small Flow to try.
  init(): void {
    ignoreLocalFiles(this.dir)

    // Where this folder's own config keeps its Flows and worktrees, as the server and watcher read it.
    const { flows, worktrees } = this.paths()
    const isNew = !existsSync(flows)

    mkdirSync(flows, { recursive: true })
    mkdirSync(worktrees, { recursive: true })
    if (isNew) copyFileSync(join(this.root, "flows/agent-smoke.json"), join(flows, "agent-smoke.json"))
  }

  // The Flows and worktrees folders this folder's fl0.yaml names, or the ones in its .fl0.
  private paths(): { flows: string; worktrees: string } {
    const config = Fl0Config.load({ cwd: this.dir, env: {} })
    const setting = (name: string) => (config.folder === this.dir ? config.settings.find(s => s.name === name)?.value : undefined)

    return { flows: setting("FL0_FLOWS") ?? join(this.home, "flows"), worktrees: setting("FL0_WORKTREES") ?? join(this.home, "worktrees") }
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
      this.launch("apps/web", "vite", [...webCommand(this.root), "--port", String(webPort), "--strictPort", ...(network ? ["--host", "0.0.0.0"] : [])], env),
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

    // After a reboot the ids may belong to other programs, so only this folder's fl0 processes are stopped.
    const ours = last.pids.filter(pid => this.owns(pid))
    for (const pid of ours) signal(pid, "SIGTERM")

    const deadline = Date.now() + 15_000
    while (ours.some(isAlive) && Date.now() < deadline) await pause(100)
    for (const pid of ours.filter(isAlive)) signal(pid, "SIGKILL")
    // One still running stays on record, so a later down can try it again.
    writeFileSync(this.file, `${JSON.stringify({ ...last, pids: last.pids.filter(isAlive) }, null, 2)}\n`)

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
    // A server left by another start may answer for this folder, so the recorded processes must be its own and running.
    if (!pids.length || !pids.every(pid => this.owns(pid))) return false

    try {
      const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(3000) })

      return ((await res.json()) as { dir?: string }).dir === this.dir
    } catch {
      return false
    }
  }

  private serverEnv(apiPort: number): NodeJS.ProcessEnv {
    const inherited = Object.fromEntries(Object.entries(this.env).filter(([name]) => !SESSION_ENV.test(name) && !FOLDER_ENV.test(name)))

    return {
      ...inherited,
      // The server loads this folder's fl0.yaml and .fl0/.env, not those above the checkout it runs from.
      FL0_CWD: this.dir,
      FL0_HOST: "127.0.0.1",
      FL0_PORT: String(apiPort),
      FL0_REPO: this.dir,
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

  // Told by the folder in its environment, not its path: another release or checkout of fl0 may have started it.
  private owns(pid: number): boolean {
    try {
      // The whole value, so a folder whose path starts with this one's isn't taken for it.
      return `${execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim()} `.includes(` FL0_CWD=${this.dir} `)
    } catch {
      return false
    }
  }
}

// A release CI built serves the canvas it built, through the same proxy to the server; a checkout serves its source live.
export function webCommand(root: string): string[] {
  const built = existsSync(join(root, MANIFEST)) && existsSync(join(root, "apps/web/dist/index.html"))

  return built ? ["preview"] : ["--bypass-lock"]
}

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
    // The address the server binds: the wildcard one can look free while 127.0.0.1 is taken.
    probe.listen(port, "127.0.0.1", () => {
      const found = (probe.address() as { port: number }).port
      probe.close(() => done(found))
    })
  })
}
