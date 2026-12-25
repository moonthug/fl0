import type { Adapter, ChannelDef } from "@fl0/adapters"
import { renderOptions, renderTemplate, templateOf } from "@fl0/graph"
import { z } from "zod"
import type { Executor, NodeResult } from "../executor.ts"

// The channels a human node can ask on, by type name.
export type ChannelRegistry = Record<string, ChannelDef>

// Built in: the question shows on the canvas, and answers come through the server's answer route.
export const uiChannel: ChannelDef = {
  config: z.object({}),
  ask: async () => ({}),
  listen: () => () => {},
  close: async () => {},
}

// "ui" plus every channel the adapters provide.
export const channelRegistry = (adapters: Record<string, Pick<Adapter, "channels">> = {}): ChannelRegistry =>
  Object.assign({ ui: uiChannel }, ...Object.values(adapters).map(a => a.channels ?? {}))

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

// A human node asks on each of its channels: the run waits until someone answers on one or its time runs out, and the engine resumes it.
export class HumanExecutor implements Executor<"human"> {
  constructor(private readonly channels: ChannelRegistry = { ui: uiChannel }) {}

  async run(node: Parameters<Executor<"human">["run"]>[0], ctx: Parameters<Executor<"human">["run"]>[1]): Promise<NodeResult> {
    const question = renderTemplate(templateOf(node, "question"), ctx.data)
    const options = renderOptions(templateOf(node, "options"), ctx.data)
    const emptied = options?.kind === "choice" || options?.kind === "pick" ? !options.choices.length : options?.fields.some(f => f.choices && !f.choices.length)
    if (emptied) return { kind: "failed", reason: "options: every choice rendered empty", cause: "human" }
    const settled = await Promise.allSettled(templateOf(node, "channels").map(async ({ type, ...raw }) => {
      const channel = this.channels[type]
      if (!channel) throw new Error(`no channel "${type}"`)
      const rendered = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, renderTemplate(v, ctx.data)]))
      const config = channel.config.safeParse(rendered)
      if (!config.success) throw new Error(`config: ${config.error.issues.map(i => `${i.path.join(".") || "(config)"}: ${i.message}`).join("; ")}`)

      return channel.ask({ runId: ctx.runId, nodeId: node.id, question, ...(options && { options }), config: config.data })
    }))

    const asks = settled.flatMap((s, i) => (s.status === "fulfilled" ? [{ channel: node.channels[i]!.type, ref: s.value }] : []))
    const askFailures = settled.flatMap((s, i) => (s.status === "rejected" ? [{ channel: node.channels[i]!.type, reason: reasonOf(s.reason) }] : []))
    if (!asks.length) return { kind: "failed", reason: `every channel failed to ask: ${askFailures.map(f => `${f.channel}: ${f.reason}`).join("; ")}`, cause: "human" }

    return { kind: "waiting", until: new Date(Date.now() + node.timeoutMin * 60_000), question, ...(options && { options }), asks, askFailures }
  }
}

export const humanExecutor = new HumanExecutor()
