import { z } from "zod"
import type { Flow } from "./schema.ts"
import { CLAUDE_MODELS } from "./suggest.ts"
import type { Issue } from "./validate.ts"

export const FLOW_SUGGEST_LIMITS = { message: 4000, turns: 40, flow: 200_000 }

// One turn of the conversation that builds a Flow: what the person asked for or answered, and what Claude said back.
export const FlowChatTurn = z.object({
  role: z.enum(["user", "assistant"]),
  text: z.string().max(FLOW_SUGGEST_LIMITS.message, `a message is longer than ${FLOW_SUGGEST_LIMITS.message} characters`),
})
export type FlowChatTurn = z.infer<typeof FlowChatTurn>

// `flow` is the draft on the canvas, sent when the person asks to change it rather than start afresh; it is checked by the server, not here.
export const FlowSuggestRequest = z.object({
  turns: z.array(FlowChatTurn).min(1).max(FLOW_SUGGEST_LIMITS.turns),
  model: z.enum(CLAUDE_MODELS, { error: `the model must be one of ${CLAUDE_MODELS.join(", ")}` }),
  flow: z.unknown().optional(),
})
export type FlowSuggestRequest = z.input<typeof FlowSuggestRequest>

// What the server sends back while it works, one JSON object per line (NDJSON), ending with `done` or `error`.
export type FlowSuggestEvent =
  // What it is doing now, such as "Reading the adapters" or "Checking the Flow"; sent again with the same id as its status changes.
  | { type: "step"; id: string; label: string; status: "running" | "done" | "failed"; detail?: string }
  // Claude's own words to the person: its plan, or what it built and why. May arrive in several pieces to be joined.
  | { type: "text"; text: string }
  // Something Claude needs to know before it can go on; the answer comes back as the next user turn. `choices` are offered as buttons.
  | { type: "question"; id: string; text: string; choices?: string[] }
  // A Flow that passed validation, or the closest it got with the issues left. Nothing is saved: the canvas shows it and the person accepts it.
  | { type: "flow"; flow: Flow; issues: Issue[]; summary: string }
  | { type: "error"; message: string }
  | { type: "done" }
