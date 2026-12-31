import { renderTemplate } from "@fl0/graph"
import { execa } from "execa"
import type { RunContext } from "../executor.ts"
import { commitEnv } from "../git-env.ts"
import { nodeEnv } from "../node-env.ts"
import { cut } from "./transcript.ts"

const TAIL = 4000
// Past this many lines a node logs one "output cut" entry and no more, so a noisy command can't flood the event log.
export const MAX_OUTPUT_ENTRIES = 1000

// How long a stopped command's process group has to end on SIGTERM before it gets SIGKILL.
const GRACE_MS = 2000

export type CommandOutput = { exitCode: number; stdout: string; durationMs: number }

// The argv a command runs with, its {{…}} templates filled in.
export const commandArgv = (cmd: string[], ctx: Pick<RunContext, "data">): string[] => cmd.map(part => renderTemplate(part, ctx.data))

// The env fl0 adds to a command, split so a cache key hashes only the part that stays the same from Run to Run.
export async function fl0Env(ctx: Pick<RunContext, "runId">): Promise<{ stable: Record<string, string>; perRun: Record<string, string> }> {
  // FL0_RUN_ID differs on every Run, so hashing it would keep a later Run from ever reusing a result.
  return { stable: { ...(await commitEnv()), FORCE_COLOR: "0" }, perRun: { FL0_RUN_ID: ctx.runId } }
}

// Runs a templated command in the run's workspace. Output is the combined stdout and stderr, tail only; each line is logged as it comes.
// noExit is set only when the command didn't exit by itself, as on a timeout or a signal, so callers that don't care can pass the rest on as the output.
export async function runCommand(cmd: string[], timeoutSec: number, ctx: RunContext, signal: AbortSignal): Promise<CommandOutput & { noExit?: true }> {
  const [file, ...args] = commandArgv(cmd, ctx)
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

  const env = await fl0Env(ctx)
  // Its own process group, so a stop reaches turbo, vitest and every other grandchild: they hold the pipes open, and execa signals only its child.
  const subprocess = execa(file!, args, {
    cwd: ctx.workspace,
    all: true,
    reject: false,
    detached: true,
    // The parent's environment goes in filtered, not whole.
    extendEnv: false,
    env: { ...nodeEnv(), ...env.stable, ...env.perRun },
    ...(log ? { stdout: report("stdout"), stderr: report("stderr") } : {}),
  })

  const group = subprocess.pid
  const kill = (sig: NodeJS.Signals) => {
    if (group === undefined) return
    // Best effort: it runs in listeners and timers, where a throw (EPERM from a group of zombies, say) would crash the whole fl0 process.
    try {
      process.kill(-group, sig)
    } catch {}
  }
  let forced: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  // Only a stop or a timeout ends the group: a server the command left in the background, as for a later Node to use, keeps going.
  const stop = () => {
    kill("SIGTERM")
    forced ??= setTimeout(() => kill("SIGKILL"), GRACE_MS)
  }
  const timer = setTimeout(() => {
    timedOut = true
    stop()
  }, timeoutSec * 1000)
  signal.addEventListener("abort", stop, { once: true })
  if (signal.aborted) stop()

  let result: Awaited<typeof subprocess>
  try {
    result = await subprocess
  } finally {
    signal.removeEventListener("abort", stop)
    clearTimeout(timer)
    clearTimeout(forced)
    // Whatever shrugged off a stop's SIGTERM but let go of the pipes.
    if (forced) kill("SIGKILL")
  }

  return {
    // A command that catches the timeout's SIGTERM and exits 0 still ran out of time.
    exitCode: timedOut && !result.exitCode ? 1 : (result.exitCode ?? 1),
    stdout: (result.all ?? "").slice(-TAIL),
    durationMs: Date.now() - started,
    ...(timedOut || typeof result.exitCode !== "number" ? { noExit: true as const } : {}),
  }
}
