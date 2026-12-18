import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join, resolve } from "node:path"
import { SqliteEventLog, openDb } from "@fl0/db"
import { describe, expect, it } from "vitest"
import { nearest } from "./suggest.ts"

const server = resolve(import.meta.dirname, "../..")
const COMMANDS = ["up", "down", "validate", "flows", "run", "runs", "watch", "stop", "release", "browse", "config"]

// A fl0.yaml folder of its own, with its database where fl0 keeps it.
function newFolder() {
  const dir = mkdtempSync(join(tmpdir(), "fl0-cli-"))
  mkdirSync(join(dir, "home"))
  mkdirSync(join(dir, ".fl0/flows"), { recursive: true })
  writeFileSync(join(dir, "fl0.yaml"), "")

  return { dir, log: new SqliteEventLog(openDb(join(dir, ".fl0/fl0.sqlite"))) }
}

const fl0 = (...args: string[]) => fl0In(newFolder().dir, ...args)

// The CLI in dir, with an explicit env so nothing from this machine's shell reaches it.
function fl0In(dir: string, ...args: string[]) {
  const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
    cwd: server,
    env: { PATH: process.env.PATH!, HOME: join(dir, "home"), FL0_CWD: dir },
    encoding: "utf8",
  })

  return { code: result.status, out: result.stdout, err: result.stderr, dir }
}

describe("fl0 on the command line", () => {
  it("lists every command with one line each", () => {
    const { code, out } = fl0("--help")
    const listed = out.split("Commands:\n")[1]!.trimEnd().split("\n")

    expect(code).toBe(0)
    expect(listed.map(line => line.trim().split(" ")[0])).toEqual([...COMMANDS, "help"])
  }, 30_000)

  it("shows a command's arguments", () => {
    const { code, out } = fl0("run", "--help")

    expect(code).toBe(0)
    expect(out).toMatch(/^Usage: fl0 run \[options\] <flow> \[pairs\.\.\.\]$/m)
    expect(out).toMatch(/^ {2}pairs +trigger data as key=value/m)
  }, 30_000)

  it("prints dev as its version in a development checkout", () => {
    const { code, out } = fl0("--version")

    expect(code).toBe(0)
    expect(out.trim()).toBe("dev")
  }, 30_000)

  it("points an unknown command to the one most likely meant, and exits 1", () => {
    const { code, err } = fl0("logs")

    expect(code).toBe(1)
    expect(err.trim()).toBe("error: unknown command 'logs'\n(Did you mean runs?)")
  }, 30_000)

  it("passes a command its arguments and options", () => {
    const { code, out, dir } = fl0("stop", "run-1", "--by", "build-bot")

    expect(code).toBe(1)
    expect(out.trim()).toBe(`no run run-1 in ${join(dir, ".fl0/fl0.sqlite")}`)
  }, 30_000)
})

describe("fl0 stop", () => {
  // A Run nobody drives, so stopping it records who did.
  const running = () => {
    const folder = newFolder()
    folder.log.append({ kind: "run.started", runId: "run-1", flowId: "t", flowVersion: 1, trigger: {} })

    return { ...folder, reason: () => folder.log.read("run-1").findLast(e => e.kind === "run.finished") }
  }

  it("records the name --by gives", () => {
    const run = running()

    expect(fl0In(run.dir, "stop", "run-1", "--by", "build-bot").code).toBe(0)
    expect(run.reason()).toMatchObject({ status: "stopped", reason: "stopped by build-bot" })
  }, 30_000)

  it("records the login name without --by, and keeps it out of its help", () => {
    const run = running()

    expect(fl0In(run.dir, "stop", "run-1").code).toBe(0)
    expect(run.reason()).toMatchObject({ reason: `stopped by ${userInfo().username}` })
    expect(fl0("stop", "--help").out).not.toContain("(default:")
  }, 30_000)

  it.each([["--by", ""], ["--by="]])("refuses an empty name, and leaves the Run as it was: %j", (...by) => {
    const run = running()
    const { code, err } = fl0In(run.dir, "stop", "run-1", ...by)

    expect(code).toBe(1)
    expect(err).toContain("a name is needed")
    expect(run.reason()).toBeUndefined()
  }, 30_000)
})

describe("fl0 run", () => {
  // A Flow that only starts and ends, so a Run of it records its trigger data and succeeds.
  const flow = { id: "t", name: "T", version: 1, policy: { budgetUsd: 1 }, nodes: [
    { type: "trigger", id: "start", label: "Start", source: "manual", x: 0, y: 0 },
    { type: "end", id: "done", label: "Done", x: 200, y: 0 },
  ], edges: [{ id: "start-done", from: "start", to: "done" }] }
  const folderWithFlow = () => {
    const folder = newFolder()
    writeFileSync(join(folder.dir, ".fl0/flows/t.json"), JSON.stringify(flow))

    return folder
  }

  it("gives the trigger its key=value pairs: a value may hold =, a dotted key nests, and a key starting with - goes after --", () => {
    const { dir, log } = folderWithFlow()
    const { code } = fl0In(dir, "run", "t", "a=b=c", "issue.key=PROJ-1", "--", "--x=1")

    expect(code).toBe(0)
    expect(log.read(log.runs()[0]!.id)[0]).toMatchObject({ kind: "run.started", trigger: { a: "b=c", issue: { key: "PROJ-1" }, "--x": "1" } })
  }, 30_000)

  it("refuses a key starting with - before --, as an option it doesn't know", () => {
    const { dir, log } = folderWithFlow()
    const { code, err } = fl0In(dir, "run", "t", "--x=1")

    expect(code).toBe(1)
    expect(err.trim()).toBe("error: unknown option '--x=1'")
    expect(log.runs()).toEqual([])
  }, 30_000)
})

describe("the command most likely meant", () => {
  const commands = COMMANDS.map(name => ({ name, similar: name === "runs" ? ["logs"] : [] }))

  it("is the one that lists the word typed, before any spelled alike", () => {
    expect(nearest("logs", commands)).toBe("runs")
  })

  it("doesn't care about case", () => {
    expect(nearest("LOGS", commands)).toBe("runs")
    expect(nearest("VALDATE", commands)).toBe("validate")
  })

  it("is none for a word so short that every command is as close", () => {
    expect(nearest("rm", commands)).toBeUndefined()
    expect(nearest("", commands)).toBeUndefined()
  })

  it("is otherwise the nearest spelling, or none when nothing is close", () => {
    expect(nearest("valdate", commands)).toBe("validate")
    expect(nearest("xyzzy", commands)).toBeUndefined()
  })
})
