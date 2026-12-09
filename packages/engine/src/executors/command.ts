import { renderTemplate } from "@fl0/graph"
import { execa } from "execa"
import type { RunContext } from "../executor.ts"

const TAIL = 4000

export type CommandOutput = { exitCode: number; stdout: string; durationMs: number }

// Runs a templated command in the run's workspace. Output is the combined stdout and stderr, tail only.
export async function runCommand(cmd: string[], timeoutSec: number, ctx: RunContext, signal: AbortSignal): Promise<CommandOutput> {
  const [file, ...args] = cmd.map(part => renderTemplate(part, ctx.data))
  const started = Date.now()

  const result = await execa(file!, args, {
    cwd: ctx.workspace,
    all: true,
    reject: false,
    timeout: timeoutSec * 1000,
    cancelSignal: signal,
    env: { FL0_RUN_ID: ctx.runId, FORCE_COLOR: "0" },
  })

  return {
    exitCode: result.exitCode ?? 1,
    stdout: (result.all ?? "").slice(-TAIL),
    durationMs: Date.now() - started,
  }
}
