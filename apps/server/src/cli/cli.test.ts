import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { nearest } from "./suggest.ts"

const server = resolve(import.meta.dirname, "../..")
const COMMANDS = ["up", "down", "validate", "flows", "run", "runs", "watch", "stop", "release", "browse", "config"]

// The CLI in a folder of its own, with an explicit env so nothing from this machine's shell reaches it.
function fl0(...args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "fl0-cli-"))
  mkdirSync(join(dir, "home"))
  writeFileSync(join(dir, "fl0.yaml"), "")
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

describe("the command most likely meant", () => {
  const commands = COMMANDS.map(name => ({ name, similar: name === "runs" ? ["logs"] : [] }))

  it("is the one that lists the word typed, before any spelled alike", () => {
    expect(nearest("logs", commands)).toBe("runs")
  })

  it("is otherwise the nearest spelling, or none when nothing is close", () => {
    expect(nearest("valdate", commands)).toBe("validate")
    expect(nearest("xyzzy", commands)).toBeUndefined()
  })
})
