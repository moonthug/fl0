import jsonata from "jsonata"
import { templateOf } from "@fl0/graph"
import type { Executor, Executors } from "../executor.ts"
import { runCommand } from "./command.ts"
import { humanExecutor } from "./human.ts"

export const triggerExecutor: Executor<"trigger"> = {
  run: async (_node, ctx) => ({ kind: "finished", output: ctx.data.trigger }),
}

export const scriptExecutor: Executor<"script"> = {
  run: async (node, ctx, signal) => {
    const output = await runCommand(templateOf(node, "cmd"), node.timeoutSec, ctx, signal)

    return output.exitCode === 0
      ? { kind: "finished", output }
      : { kind: "failed", reason: `exited ${output.exitCode}: ${output.stdout.slice(-500)}`, cause: "script" }
  },
}

// A gate never fails its node: the exit code is its output, and the edges decide.
export const gateExecutor: Executor<"gate"> = {
  run: async (node, ctx, signal) => ({ kind: "finished", output: await runCommand(templateOf(node, "cmd"), node.timeoutSec, ctx, signal) }),
}

export const decisionExecutor: Executor<"decision"> = {
  run: async (node, ctx) => {
    if (node.mode !== "expr" || !node.expr) return { kind: "failed", reason: "judge decisions need the agent executor", cause: "decision" }

    return { kind: "finished", output: (await jsonata(node.expr).evaluate(ctx.data)) ?? null }
  },
}

export const basicExecutors: Executors = {
  trigger: triggerExecutor,
  script: scriptExecutor,
  gate: gateExecutor,
  decision: decisionExecutor,
  human: humanExecutor,
}
