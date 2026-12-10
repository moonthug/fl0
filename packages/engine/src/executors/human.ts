import { renderTemplate } from "@fl0/graph"
import type { Executor } from "../executor.ts"

// A human node only asks: the run waits until someone answers or its time runs out, and the engine resumes it.
export const humanExecutor: Executor<"human"> = {
  run: async (node, ctx) => ({
    kind: "waiting",
    until: new Date(Date.now() + node.timeoutMin * 60_000),
    question: renderTemplate(node.question, ctx.data),
  }),
}
