import { z } from "zod"
import type { HumanAnswer, HumanOptions } from "@fl0/graph"
import type { AskRef, ChannelDef } from "../adapter.ts"

export type FakeChannel = ChannelDef<z.ZodRecord<z.ZodString, z.ZodString>> & {
  asked: { runId: string; nodeId: string; question: string; options?: HumanOptions; config: Record<string, string> }[]
  closed: { ref: AskRef; note: string }[]
  // Answers as a person would on this channel, through whoever is listening.
  answer(ref: AskRef, answer: HumanAnswer, by: string): void
  // Makes every ask throw from now on.
  failAsks(reason: string): void
  // Makes every close from now on throw, or never settle.
  failCloses(reason: string): void
  hangCloses(): void
}

// A channel that keeps what it was asked, for tests; its refs are { channel, n }.
export function fakeChannel(name: string): FakeChannel {
  const listeners = new Set<{ asks: AskRef[]; answered: (ref: AskRef, answer: HumanAnswer, by: string) => void }>()
  const same = (a: AskRef, b: AskRef) => JSON.stringify(a) === JSON.stringify(b)
  let failure: string | undefined
  let closing: "ok" | "hang" | { reason: string } = "ok"

  const channel: FakeChannel = {
    config: z.record(z.string(), z.string()),
    asked: [],
    closed: [],
    async ask(q) {
      if (failure) throw new Error(failure)
      channel.asked.push(q)

      return { channel: name, n: channel.asked.length }
    },
    listen(asks, answered) {
      const listener = { asks, answered }
      listeners.add(listener)

      return () => listeners.delete(listener)
    },
    async close(ref, note) {
      channel.closed.push({ ref, note })
      if (closing === "hang") await new Promise(() => {})
      if (typeof closing === "object") throw new Error(closing.reason)
    },
    answer(ref, answer, by) {
      for (const l of [...listeners]) if (l.asks.some(a => same(a, ref))) l.answered(ref, answer, by)
    },
    failAsks(reason) {
      failure = reason
    },
    failCloses(reason) {
      closing = { reason }
    },
    hangCloses() {
      closing = "hang"
    },
  }

  return channel
}
