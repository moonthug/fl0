import { mkdtemp, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { COMMAND_OUTPUT } from "@fl0/graph"
import { describe, expect, it, vi } from "vitest"
import { decisionExecutor, gateExecutor, scriptExecutor } from "./basic.ts"
import type { NodeLogEntry } from "../executor.ts"
import { runCommand } from "./command.ts"
import { MAX_ENTRY_CHARS } from "./transcript.ts"
import { alive, pidsIn, TREE } from "./tree-fixture.ts"

const ctx = { runId: "r1", data: { run: { id: "r1" }, trigger: {}, nodes: {} }, workspace: tmpdir(), policy: { budgetUsd: 1, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] }, remainingUsd: 1 }

describe("runCommand", () => {
  // The canvas suggests {{nodes.<script>.output.…}} from COMMAND_OUTPUT, so it must name exactly what a command returns.
  it("returns the fields COMMAND_OUTPUT declares", async () => {
    const output = await runCommand(["node", "-e", "console.log('hi')"], 10, ctx, new AbortController().signal)

    expect(Object.keys(output).sort()).toEqual(Object.keys(COMMAND_OUTPUT.properties as object).sort())
  })

  const logged = async (cmd: string[]) => {
    const entries: NodeLogEntry[] = []
    const output = await runCommand(cmd, 10, { ...ctx, log: e => entries.push(e) }, new AbortController().signal)

    return { entries, output }
  }

  it("logs each stdout and stderr line as it comes, and keeps the combined tail as output", async () => {
    const { entries, output } = await logged(["sh", "-c", "echo out; echo err >&2"])

    expect(entries).toContainEqual({ kind: "output", stream: "stdout", text: "out" })
    expect(entries).toContainEqual({ kind: "output", stream: "stderr", text: "err" })
    expect(entries).toHaveLength(2)
    expect(output.stdout).toContain("out")
  })

  it("cuts a long line, so a noisy command can't bloat the event log", async () => {
    const { entries } = await logged(["node", "-e", `console.log("x".repeat(${MAX_ENTRY_CHARS * 2}))`])

    expect(entries).toHaveLength(1)
    expect((entries[0] as { text: string }).text.length).toBeLessThan(MAX_ENTRY_CHARS + 50)
  })

  it("stops logging past the per-node cap, saying so once", async () => {
    const { entries } = await logged(["node", "-e", "for (let i = 0; i < 5000; i++) console.log(i)"])

    expect(entries.length).toBeLessThan(5000)
    expect(entries.at(-1)).toMatchObject({ kind: "output", text: expect.stringMatching(/output cut/) })
  })

  it("kills the command's whole process tree when it is stopped, and returns at once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fl0-stop-"))
    const controller = new AbortController()
    const output = runCommand(TREE, 60, { ...ctx, workspace: dir }, controller.signal)
    const pids = await pidsIn(dir)
    const started = Date.now()
    controller.abort("stopped by me")

    await output
    expect(Date.now() - started).toBeLessThan(3000)
    await expect.poll(() => pids.filter(alive)).toEqual([])
  })

  it("kills the command's whole process tree when it times out", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fl0-timeout-"))
    const started = Date.now()
    const output = await runCommand(TREE, 1, { ...ctx, workspace: dir }, new AbortController().signal)
    const pids = await pidsIn(dir)

    expect(output.exitCode).not.toBe(0)
    expect(Date.now() - started).toBeLessThan(4000)
    await expect.poll(() => pids.filter(alive)).toEqual([])
  })

  // A script Node may start a server, as `nohup pnpm preview &`, for a later Node to use; only a stop or a timeout ends it.
  it("leaves a process the command started in the background running once it exits", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fl0-left-"))
    const output = await runCommand(["sh", "-c", "sleep 60 > /dev/null 2>&1 & echo $! > pids; echo 1 >> pids; echo 2 >> pids; exit 0"], 60, { ...ctx, workspace: dir }, new AbortController().signal)
    const [left] = await pidsIn(dir)

    expect(output.exitCode).toBe(0)
    await new Promise(r => setTimeout(r, 300))
    expect(alive(left!)).toBe(true)
    process.kill(left!, "SIGKILL")
  })

  it("doesn't pass a command that exits 0 when its timeout's SIGTERM reaches it", async () => {
    const output = await runCommand(["sh", "-c", "trap 'exit 0' TERM; sleep 60 & wait"], 1, ctx, new AbortController().signal)

    expect(output.exitCode).not.toBe(0)
  })

  // On Darwin, a group left with only zombies answers EPERM; a throw from the abort listener or a timer would take down the whole fl0 process.
  it("treats killing the group as best effort, so a refused kill neither throws nor crashes", async () => {
    const kill = process.kill.bind(process)
    const spy = vi.spyOn(process, "kill").mockImplementation((pid, sig) => {
      if (pid < 0) throw Object.assign(new Error("kill EPERM"), { code: "EPERM" })
      return kill(pid, sig)
    })
    try {
      const controller = new AbortController()
      const output = runCommand(["sleep", "1"], 60, ctx, controller.signal)
      await new Promise(r => setTimeout(r, 100))
      controller.abort("stopped by me")

      await expect(output).resolves.toMatchObject({ exitCode: 0 })
    } finally {
      spy.mockRestore()
    }
  })

  it("runs without a log", async () => {
    expect((await runCommand(["sh", "-c", "echo hi"], 10, ctx, new AbortController().signal)).exitCode).toBe(0)
  })
})

describe("scriptExecutor", () => {
  it("fails with the script kind, for a failure edge to route on", async () => {
    const node = { id: "s", type: "script" as const, label: "S", cmd: ["node", "-e", "process.exit(3)"], timeoutSec: 10, join: "any" as const, x: 0, y: 0 }

    expect(await scriptExecutor.run(node, ctx, new AbortController().signal)).toMatchObject({ kind: "failed", cause: "script", reason: expect.stringMatching(/^exited 3/) })
  })

  // The ticket title reaches sh as "$1", so $(…) in it is text, not a command.
  it("runs a shell and script with each value as its own argument", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fl0-script-"))
    const title = "$(touch pwned) ; echo x `touch pwned2` 'q\""
    const node = { id: "s", type: "script" as const, label: "S", shell: "sh" as const, script: "printf %s {{trigger.title}}", timeoutSec: 10, join: "any" as const, x: 0, y: 0 }

    const result = await scriptExecutor.run(node, { ...ctx, workspace: dir, data: { ...ctx.data, trigger: { title } } }, new AbortController().signal)

    expect(result).toMatchObject({ kind: "finished", output: { exitCode: 0, stdout: title } })
    expect(await readdir(dir)).toEqual([])
  })

  it("runs a ts script with its types stripped, a {{ref}} reaching it as a string", async () => {
    const node = { id: "s", type: "script" as const, label: "S", shell: "ts" as const, script: "const v: string = {{trigger.title}}; await Promise.resolve(); process.stdout.write(v)", timeoutSec: 10, join: "any" as const, x: 0, y: 0 }

    const result = await scriptExecutor.run(node, { ...ctx, data: { ...ctx.data, trigger: { title: "it's $(not) code" } } }, new AbortController().signal)

    expect(result).toMatchObject({ kind: "finished", output: { exitCode: 0, stdout: "it's $(not) code" } })
  })

  it("hands a ts script a value that looks like a node option, rather than node taking it", async () => {
    const node = { id: "s", type: "script" as const, label: "S", shell: "ts" as const, script: "process.stdout.write(JSON.stringify([{{trigger.title}}, process.argv.length]))", timeoutSec: 10, join: "any" as const, x: 0, y: 0 }

    const result = await scriptExecutor.run(node, { ...ctx, data: { ...ctx.data, trigger: { title: "--version" } } }, new AbortController().signal)

    expect(result).toMatchObject({ kind: "finished", output: { exitCode: 0, stdout: '["--version",2]' } })
  })
})

describe("scriptExecutor stopped", () => {
  it("ends stopped, not as a script that exited", async () => {
    const controller = new AbortController()
    const node = { id: "s", type: "script" as const, label: "S", cmd: ["sleep", "60"], timeoutSec: 60, join: "any" as const, x: 0, y: 0 }
    const result = scriptExecutor.run(node, ctx, controller.signal)
    setTimeout(() => controller.abort("stopped by me"), 100)

    expect(await result).toMatchObject({ kind: "failed", reason: "stopped by me" })
  })
})

describe("gateExecutor", () => {
  // A gate that exits non-zero still finished, and its output is what a reader wants to see.
  it("logs its output, even when its command exits non-zero", async () => {
    const entries: NodeLogEntry[] = []
    const node = { id: "g", type: "gate" as const, label: "G", cmd: ["sh", "-c", "echo checking; echo broke >&2; exit 1"], timeoutSec: 10, join: "any" as const, x: 0, y: 0 }

    const result = await gateExecutor.run(node, { ...ctx, log: e => entries.push(e) }, new AbortController().signal)

    expect(result).toMatchObject({ kind: "finished", output: { exitCode: 1 } })
    expect(entries).toEqual([
      { kind: "output", stream: "stdout", text: "checking" },
      { kind: "output", stream: "stderr", text: "broke" },
    ])
  })
})

describe("decisionExecutor", () => {
  it("names its own kind when it can't decide", async () => {
    const node = { id: "d", type: "decision" as const, label: "D", mode: "judge" as const, join: "any" as const, x: 0, y: 0 }

    expect(await decisionExecutor.run(node, ctx, new AbortController().signal)).toMatchObject({ kind: "failed", cause: "decision" })
  })
})
