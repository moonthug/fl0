import { type Adapter, OpRefused } from "@fl0/adapters"
import { renderTemplate, templateOf, templateRefs } from "@fl0/graph"
import type { z } from "zod"
import type { Executor, NodeResult } from "../executor.ts"

const describe = (error: z.ZodError) => error.issues.map(i => `${i.path.join(".") || "(input)"}: ${i.message}`).join("; ")

// Runs a store node as one adapter op: rendered args in through op.input, result out through op.output.
export class StoreExecutor implements Executor<"store"> {
  private readonly connected = new Map<string, Promise<void>>()

  constructor(private readonly adapters: Record<string, Adapter>) {}

  async run(node: Parameters<Executor<"store">["run"]>[0], ctx: Parameters<Executor<"store">["run"]>[1], signal: AbortSignal): Promise<NodeResult> {
    const adapter = this.adapters[node.adapter]
    if (!adapter) return { kind: "failed", cause: "adapter", reason: `no adapter "${node.adapter}"` }
    const op = adapter.ops[node.op]
    if (!op) return { kind: "failed", cause: "adapter", reason: `adapter "${node.adapter}" has no op "${node.op}"` }

    // A template that renders empty is left out, so the op's default applies rather than "".
    const args = Object.fromEntries(Object.entries(templateOf(node, "args")).flatMap(([key, text]) => {
      const value = renderTemplate(text, ctx.data)

      return value === "" && templateRefs(text).length ? [] : [[key, value]]
    }))

    const input = op.input.safeParse(args)
    if (!input.success) return { kind: "failed", cause: "adapter", reason: `${node.adapter}.${node.op} args: ${describe(input.error)}` }

    await this.connect(node.adapter, adapter)
    // The same on every attempt of this visit, so a keyed op finds what an earlier attempt did.
    const key = `${ctx.runId}:${node.id}:${ctx.visit ?? 0}`
    let result: Awaited<ReturnType<typeof abortable>>
    try {
      result = await abortable(op.run(input.data, { key, signal }), signal)
    } catch (err) {
      // Any other throw reaches the engine as cause "adapter", which retry.on lists by default.
      if (err instanceof OpRefused) return { kind: "failed", cause: err.cause, reason: err.message }
      throw err
    }
    if (result.aborted) return { kind: "failed", cause: "adapter", reason: "aborted" }

    const output = op.output.safeParse(result.value)
    if (!output.success) return { kind: "failed", cause: "adapter", reason: `${node.adapter}.${node.op} returned: ${describe(output.error)}` }

    return { kind: "finished", output: output.data }
  }

  // Connects each adapter once, on its first store node; a failed connect is tried again next time.
  private connect(id: string, adapter: Adapter): Promise<void> {
    let connecting = this.connected.get(id)
    if (!connecting) {
      connecting = adapter.connect()
      connecting.catch(() => this.connected.delete(id))
      this.connected.set(id, connecting)
    }

    return connecting
  }
}

// An op that ignores its signal may keep a wait going for many minutes, so the node stops waiting on it here.
async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<{ aborted: false; value: T } | { aborted: true }> {
  if (signal.aborted) return { aborted: true }
  let onAbort = () => {}
  const aborted = new Promise<{ aborted: true }>(resolve => {
    onAbort = () => resolve({ aborted: true })
    signal.addEventListener("abort", onAbort, { once: true })
  })

  try {
    return await Promise.race([work.then(value => ({ aborted: false as const, value })), aborted])
  } finally {
    signal.removeEventListener("abort", onAbort)
  }
}
