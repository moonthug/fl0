import { renderTemplate } from "@fl0/graph"
import { execa } from "execa"
import type { RunContext } from "../executor.ts"
import { commitEnv } from "../git-env.ts"
import { nodeEnv } from "../node-env.ts"
import { cut } from "./transcript.ts"

const TAIL = 4000
// Past this many lines a node logs one "output cut" entry and no more, so a noisy command can't flood the event log.
export const MAX_OUTPUT_ENTRIES = 1000

export type CommandOutput = { exitCode: number; stdout: string; durationMs: number }

// Runs a templated command in the run's workspace. Output is the combined stdout and stderr, tail only; each line is logged as it comes.
export async function runCommand(cmd: string[], timeoutSec: number, ctx: RunContext, signal: AbortSignal): Promise<CommandOutput> {
  const [file, ...args] = cmd.map(part => renderTemplate(part, ctx.data))
  const started = Date.now()
  const { log } = ctx
  let logged = 0
  const report = (stream: "stdout" | "stderr") =>
    function* (line: unknown) {
      if (log && logged <= MAX_OUTPUT_ENTRIES) {
        logged++
        log({ kind: "output", stream, text: logged > MAX_OUTPUT_ENTRIES ? `… output cut after ${MAX_OUTPUT_ENTRIES} lines` : cut(String(line)) })
      }
      yield line
    }

  const commitEnvNow = await commitEnv()
  const result = await execa(file!, args, {
    cwd: ctx.workspace,
    all: true,
    reject: false,
    timeout: timeoutSec * 1000,
    cancelSignal: signal,
    // The parent's environment goes in filtered, not whole.
    extendEnv: false,
    env: { ...nodeEnv(), ...commitEnvNow, FL0_RUN_ID: ctx.runId, FORCE_COLOR: "0" },
    ...(log ? { stdout: report("stdout"), stderr: report("stderr") } : {}),
  })

  return {
    exitCode: result.exitCode ?? 1,
    stdout: (result.all ?? "").slice(-TAIL),
    durationMs: Date.now() - started,
  }
}
