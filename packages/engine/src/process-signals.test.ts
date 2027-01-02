import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { HookInput } from "@anthropic-ai/claude-agent-sdk"
import { describe, expect, it } from "vitest"
import { checkSignals, processCwd, signalsHook } from "./process-signals.ts"

const root = "/home/me/fl0"
const workspace = `${root}/.fl0/worktrees/run-1`
const cwds: Record<number, string> = { 4242: `${workspace}/apps/server`, 4243: workspace, 100: root }
const lookup = (pid: number) => cwds[pid]
const check = (command: string) => checkSignals(command, workspace, lookup)

describe("checkSignals", () => {
  it.each([
    ["pkill -f server.ts"],
    [`pkill -TERM -f "tsx.*src/server.ts"`],
    ["killall node"],
    ["cd x && killall node"],
    ["sudo pkill node"],
    ["/usr/bin/pkill node"],
    ["kill $(pgrep -f vite)"],
    ["kill `pgrep node`"],
    ["pgrep node | xargs kill"],
    ["pgrep node | xargs -r kill -9"],
    ["kill -9 -1"],
    ["kill -- -123"],
    ["kill 0"],
    ["cd .. && fl0 down"],
    ["cd ../.. && pnpm fl0 stop run-1"],
    ["fl0 down --dir /home/me/fl0"],
  ])("refuses %s, naming the rule", command => {
    const verdict = check(command)

    expect(verdict).toMatchObject({ allowed: false })
    expect(verdict.allowed || verdict.reason).toMatch(/Stop only processes you started/)
  })

  it.each([
    ["kill 4242"],
    ["kill -TERM 4242 4243"],
    ["kill -s KILL 4242"],
    ["sleep 30 & kill $!"],
    ["grep -r pkill docs"],
    [`rg "killall node" README.md`],
    ["kill -l"],
    ["fl0 down"],
    ["cd apps/server && fl0 stop run-1"],
    ["pnpm typecheck && pnpm test"],
  ])("allows %s", command => {
    expect(check(command)).toEqual({ allowed: true })
  })

  it("refuses a pid whose folder is outside the workspace, such as the checkout's own fl0 up", () => {
    expect(check("kill 100")).toMatchObject({ allowed: false, reason: expect.stringContaining("100") })
  })

  it("refuses a pid whose folder it can't tell", () => {
    expect(check("kill 4242 999")).toMatchObject({ allowed: false, reason: expect.stringContaining("999") })
  })

  it("refuses the pid of the fl0 running the agent, wherever it runs", () => {
    expect(checkSignals(`kill ${process.pid}`, workspace, () => workspace)).toMatchObject({ allowed: false })
  })

  it("lets an agent stop a real process it started in its workspace, and no other", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-signals-"))
    const sleeper = spawn("sleep", ["30"], { cwd: dir, stdio: "ignore" })
    try {
      await new Promise(resolve => sleeper.once("spawn", resolve))

      expect(processCwd(sleeper.pid!)).toBeDefined()
      expect(checkSignals(`kill ${sleeper.pid}`, dir)).toEqual({ allowed: true })
      expect(checkSignals(`kill ${sleeper.pid}`, join(dir, "elsewhere"))).toMatchObject({ allowed: false })
    } finally {
      sleeper.kill()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("signalsHook", () => {
  const run = (tool_name: string, command: string) =>
    signalsHook(workspace, lookup).hooks[0]!(
      { hook_event_name: "PreToolUse", tool_name, tool_input: { command } } as unknown as HookInput,
      undefined,
      { signal: new AbortController().signal },
    )

  it("denies a Bash command that kills by pattern, with the reason, whatever the Flow's guard policy says", async () => {
    expect(await run("Bash", "pkill -f server.ts")).toMatchObject({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(/by name or pattern/) },
    })
  })

  it("lets other commands and tools through", async () => {
    expect(await run("Bash", "kill 4242")).toEqual({})
    expect(await run("Grep", "pkill")).toEqual({})
  })
})
