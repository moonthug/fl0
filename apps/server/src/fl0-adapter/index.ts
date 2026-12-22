import { defineAdapter, type Adapter } from "@fl0/adapters"
import { Fl0Config } from "../config/config.ts"
import type { FlowSwitch } from "../flow-switch.ts"
import type { PrOutcome } from "../scorecard.ts"
import { fl0Ops, type Retrier } from "./ops.ts"
import type { Fl0Sources } from "./runs.ts"
import { fl0Triggers } from "./triggers.ts"

export interface Fl0Options {
  // Opens fl0's database, called once, on first use.
  open: () => Fl0Sources
  // What became of a PR, for the scorecard; left out, every PR counts as unknown.
  prState?: (url: string) => Promise<PrOutcome | undefined>
  // Values to hide wherever they appear; left out, the secrets in this process's environment.
  secrets?: () => readonly string[]
  onError?: (trigger: string, error: unknown) => void
  now?: () => number
}

// retryWith is called by a process that can drive a retried Run to its end; elsewhere the retryRun op refuses.
// switchWith is called by a process that has read fl0.yaml, whose flows.off its switches know; without it no Flow starts off.
export type Fl0Adapter = Adapter & { retryWith(retrier: Retrier): void; switchWith(switches: FlowSwitch): void }

// fl0 as an Adapter: its Runs, scorecards and versions as store ops, a Flow's switch with them, and its Runs ending as triggers (ADR 0024).
export function createFl0(options: Fl0Options): Fl0Adapter {
  let opened: Fl0Sources | undefined
  let retrier: Retrier | undefined
  let switches: FlowSwitch | undefined
  const now = options.now ?? Date.now
  const sources = () => {
    opened ??= options.open()

    return switches ? { ...opened, switches } : opened
  }

  const adapter = defineAdapter({
    id: "fl0",
    // A small Flow: one Node leading to two.
    icon: { viewBox: "0 0 24 24", body: `<path d="M8 12h3M11 12c3 0 2-6 5-6M11 12c3 0 2 6 5 6" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="5" cy="12" r="3" fill="currentColor"/><circle cx="19" cy="6" r="3" fill="currentColor"/><circle cx="19" cy="18" r="3" fill="currentColor"/>` },
    connect: async () => void sources(),
    ops: fl0Ops({
      sources,
      prState: options.prState ?? (async () => undefined),
      secrets: options.secrets ?? (() => Fl0Config.none().secretValues(process.env)),
      retrier: () => retrier,
      now,
    }),
    triggers: fl0Triggers({ sources, now, onError: options.onError ?? ((trigger, error) => console.error(`fl0 ${trigger}: ${(error as Error).message}`)) }),
  })

  return { ...adapter, retryWith: given => void (retrier = given), switchWith: given => void (switches = given) }
}
