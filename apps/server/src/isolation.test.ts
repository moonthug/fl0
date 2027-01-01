import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { Project } from "./project.ts"

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `fl0-${name}-`)))
const hasLsof = spawnSync("lsof", ["-v"]).error === undefined
const serverDir = resolve(import.meta.dirname, "..")

// A cron Flow that ends at once, so a watcher stays up and a Run needs no agent.
const daily = {
  id: "daily", name: "daily", version: 1, policy: { budgetUsd: 1 },
  nodes: [
    { id: "noon", type: "trigger", label: "Noon", source: "cron", cron: "0 12 * * *", x: 0, y: 0 },
    { id: "done", type: "end", label: "Done", x: 0, y: 100 },
  ],
  edges: [{ id: "noon-done", from: { node: "noon", port: "out" }, to: { node: "done", port: "in" } }],
}

// What a fl0 started with this environment sees: its own folder and a home of its own, and no paths from the caller.
function env(home: string, cwd: string): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(FL0_|INIT_CWD$)/.test(name)))

  return { ...inherited, FL0_HOME: home, FL0_CWD: cwd }
}

function folder(name: string): string {
  const dir = temp(name)
  execFileSync("git", ["init", "-q"], { cwd: dir })
  writeFileSync(join(dir, "fl0.yaml"), "")
  mkdirSync(join(dir, ".fl0/flows"), { recursive: true })
  writeFileSync(join(dir, ".fl0/flows/daily.json"), JSON.stringify(daily))

  return dir
}

const cli = (args: string[], environment: NodeJS.ProcessEnv) =>
  spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { cwd: serverDir, env: environment, encoding: "utf8" })

// Every file under the given roots that this process, or one it started, has open.
function openFiles(pids: number[], roots: string[]): Set<string> {
  const out = spawnSync("lsof", ["-F", "n", "-p", pids.join(",")], { encoding: "utf8" }).stdout
  const names = out.split("\n").filter(line => line.startsWith("n/")).map(line => line.slice(1).replace(/^\/private\//, "/"))

  return new Set(names.filter(name => roots.some(root => name.startsWith(`${root.replace(/^\/private\//, "/")}/`))))
}

function descendants(pid: number): number[] {
  const out = spawnSync("pgrep", ["-g", String(pid)], { encoding: "utf8" }).stdout

  return [pid, ...out.split("\n").filter(Boolean).map(Number)]
}

describe.skipIf(!hasLsof)("two folders' fl0s", () => {
  const projects: Project[] = []
  const watchers: ChildProcess[] = []
  afterAll(async () => {
    for (const watcher of watchers) watcher.kill("SIGTERM")
    for (const project of projects) await project.down()
  })

  it("open no file in common, and keep nothing a Run writes in fl0's own folder", async () => {
    const home = temp("home")
    const [a, b] = [folder("a"), folder("b")]
    const pids: number[][] = []

    for (const dir of [a, b]) {
      const project = new Project(dir, { env: env(home, dir), home })
      projects.push(project)
      const { instance } = await project.up()

      const watcher = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "watch"], { cwd: serverDir, env: env(home, dir), detached: true })
      watchers.push(watcher)
      await new Promise<void>((done, fail) => {
        let seen = ""
        watcher.stdout!.on("data", chunk => {
          seen += String(chunk)
          if (seen.includes("watching daily")) done()
        })
        watcher.once("exit", () => fail(new Error(`fl0 watch stopped: ${seen}`)))
      })
      pids.push([...instance.pids.flatMap(descendants), ...descendants(watcher.pid!)])
    }

    const roots = [a, b, home]
    const [inA, inB] = pids.map(group => openFiles(group, roots))
    expect([...inA!].some(name => name.endsWith(".fl0/fl0.sqlite"))).toBe(true)
    expect([...inA!].filter(name => inB!.has(name))).toEqual([])
    expect(readdirSync(home)).toEqual([])
  }, 300_000)

  it("show, in each canvas, the Runs that folder's own commands start, and never another folder's", async () => {
    const home = temp("home")
    const [mine, theirs] = [folder("mine"), folder("theirs")]
    const urls: string[] = []
    for (const dir of [mine, theirs]) {
      const project = new Project(dir, { env: env(home, dir), home })
      projects.push(project)
      urls.push((await project.up()).instance.url)
    }

    const ran = cli(["run", "daily"], env(home, mine))
    expect(ran.status, ran.stdout + ran.stderr).toBe(0)

    const runs = async (url: string) => ((await (await fetch(`${url}/api/runs`)).json()) as { items: { flowId: string; status: string }[] }).items
    expect(await runs(urls[0]!)).toMatchObject([{ flowId: "daily", status: "succeeded" }])
    expect(await runs(urls[1]!)).toEqual([])
  }, 300_000)
})
