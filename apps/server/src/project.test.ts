import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { Project, type Instance } from "./project.ts"

const folder = () => mkdtempSync(join(tmpdir(), "fl0-project-"))
const health = async (url: string) => (await fetch(`${url}/api/health`)).json()

describe("a folder's own fl0", () => {
  const started: Project[] = []
  afterEach(async () => {
    for (const project of started.splice(0)) await project.down()
  })
  const project = (dir = folder()) => {
    const p = new Project(dir)
    started.push(p)

    return p
  }

  it("creates .fl0 with a Flow to try, and only its Flows are git's", () => {
    const p = project()
    execFileSync("git", ["init", "-q"], { cwd: p.dir })
    p.init()
    writeFileSync(join(p.home, "fl0.db"), "")

    expect(readdirSync(p.home).sort()).toEqual([".gitignore", "fl0.db", "flows", "worktrees"])
    expect(execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: p.dir, encoding: "utf8" }).trim().split("\n")).toEqual([".fl0/.gitignore", ".fl0/flows/agent-smoke.json"])
  })

  it("leaves what is already there alone", () => {
    const p = project()
    p.init()
    rmSync(join(p.home, "flows/agent-smoke.json"))
    writeFileSync(join(p.home, ".gitignore"), "mine")
    p.init()

    expect(readdirSync(join(p.home, "flows"))).toEqual([])
    expect(readFileSync(join(p.home, ".gitignore"), "utf8")).toBe("mine")
  })

  it("won't start in the folder that holds fl0's own .fl0", () => {
    const dir = new Project(folder()).dir

    expect(() => new Project(dir, { home: join(dir, ".fl0") })).toThrow("is fl0's own folder")
  })

  it("runs two folders side by side, each with its own Flows, and starts again on the same ports", async () => {
    const [a, b] = [project(), project()]
    const first = await a.up()
    const second = await b.up()

    expect(first.started).toBe(true)
    expect(await health(first.instance.url)).toEqual({ ok: true, dir: a.dir, home: homedir() })
    expect(await health(second.instance.url)).toEqual({ ok: true, dir: b.dir, home: homedir() })
    expect(existsSync(join(a.home, "fl0.db")) && existsSync(join(b.home, "fl0.db"))).toBe(true)

    rmSync(join(a.home, "flows/agent-smoke.json"))
    expect(await (await fetch(`${first.instance.url}/api/flows`)).json()).toEqual([])
    expect(await (await fetch(`${second.instance.url}/api/flows`)).json()).toHaveLength(1)

    expect(await a.up()).toEqual({ instance: first.instance, started: false })
    expect(await a.down()).toBe(true)
    await expect(health(first.instance.apiUrl)).rejects.toThrow()
    expect(await health(second.instance.url)).toEqual({ ok: true, dir: b.dir, home: homedir() })

    expect((await a.up()).instance).toMatchObject({ url: first.instance.url, apiUrl: first.instance.apiUrl })
  }, 180_000)

  it("shows the watcher's Flows and Runs, not a set of its own, in the repo the watcher works on", async () => {
    const dir = folder()
    const kept = folder()
    const shared = { repo: dir, db: join(kept, "fl0.db"), flows: join(kept, "flows"), worktrees: join(kept, "worktrees") }
    mkdirSync(shared.flows)
    const p = new Project(dir, { shared })
    started.push(p)

    const { instance } = await p.up()

    expect(p.shared).toEqual(shared)
    expect(existsSync(shared.db)).toBe(true)
    expect(readdirSync(p.home).sort()).toEqual([".gitignore", "server.json", "server.log"])
    expect(await (await fetch(`${instance.url}/api/flows`)).json()).toEqual([])
  }, 180_000)

  it("gives a fl0.yaml folder's new Flows folder the Flow to try, and adds none to Flows already there", () => {
    const dir = folder()
    const kept = folder()
    const fresh = { repo: dir, db: join(kept, "fl0.sqlite"), flows: join(kept, "new-flows"), worktrees: join(kept, "worktrees") }
    new Project(dir, { shared: fresh }).init()
    expect(readdirSync(fresh.flows)).toEqual(["agent-smoke.json"])

    const existing = { ...fresh, flows: join(kept, "flows") }
    mkdirSync(existing.flows)
    new Project(dir, { shared: existing }).init()
    expect(readdirSync(existing.flows)).toEqual([])
  })

  it("keeps its own Flows and database in any other folder", () => {
    expect(project().shared).toBeUndefined()
  })

  it("opens the canvas to the network when asked, and closes it again when not", async () => {
    const p = project()
    const open = await p.up({ network: true })
    const ip = open.instance.networkUrls?.[0]

    expect(open.instance.network).toBe(true)
    // A machine with no network has no address to try.
    if (ip) expect(await health(ip)).toEqual({ ok: true, dir: p.dir, home: homedir() })
    // The server itself never leaves this machine.
    if (ip) await expect(fetch(ip.replace(`:${open.instance.webPort}`, `:${open.instance.apiPort}`) + "/api/health")).rejects.toThrow()

    const closed = await p.up()
    expect(closed.started).toBe(true)
    expect(closed.instance).not.toHaveProperty("network")
    expect(closed.instance.url).toBe(open.instance.url)
    if (ip) await expect(fetch(`${ip}/api/health`, { signal: AbortSignal.timeout(3000) })).rejects.toThrow()
  }, 180_000)

  it("doesn't stop a program that has since been given a recorded process id", async () => {
    const p = project()
    p.init()
    const instance: Instance = { url: "http://localhost:1", apiUrl: "http://localhost:1", apiPort: 1, webPort: 1, pids: [process.ppid] }
    writeFileSync(join(p.home, "server.json"), JSON.stringify(instance))

    expect(await p.down()).toBe(false)
    expect(() => process.kill(process.ppid, 0)).not.toThrow()
  })
})

describe("the Claude settings fl0 up reports", () => {
  const instance: Instance = { url: "http://localhost:1", apiUrl: "http://localhost:2", apiPort: 2, webPort: 1, pids: [1], claude: { configDir: "/team/claude" } }
  const settings = (env: NodeJS.ProcessEnv, recorded: Instance = instance) => new Project(folder(), { env }).claudeSettings(recorded)

  it("are the ones the running server was started with", () => {
    expect(settings({ CLAUDE_CONFIG_DIR: "/team/claude" })).toEqual(["Claude settings: /team/claude"])
  })

  it("say a restart is needed when the folder's settings have since changed", () => {
    expect(settings({})).toEqual([
      "Claude settings: /team/claude",
      "  this folder's settings now say ~/.claude (Claude Code's default); run fl0 down, then fl0 up, to use them",
    ])
  })

  it("aren't claimed for a server started before they were recorded", () => {
    const { claude: _, ...old } = instance

    expect(settings({ CLAUDE_CONFIG_DIR: "/team/claude" }, old)).toEqual(["Claude settings: not recorded by the fl0 that started it; run fl0 down, then fl0 up, to be sure"])
  })
})
