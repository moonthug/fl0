import { FLOW_SUGGEST_LIMITS, type Flow, type FlowChatTurn, type FlowSuggestEvent, type Issue } from "@fl0/graph"

export type SuggestStep = Extract<FlowSuggestEvent, { type: "step" }>
export type SuggestQuestion = Extract<FlowSuggestEvent, { type: "question" }>
export type Proposal = { flow: Flow; issues: Issue[]; summary: string }

// One request and what came back for it: steps in the order they began, Claude's words, and how it ended.
export type Exchange = {
  ask: string
  steps: SuggestStep[]
  text: string
  question?: SuggestQuestion
  proposal?: Proposal
  error?: string
  stopped?: boolean
  done: boolean
}

// `proposal` is what the canvas previews: the latest Flow Claude sent, until it is accepted or discarded.
export type FlowSuggestState = { exchanges: Exchange[]; proposal?: Proposal; working: boolean }

export type FlowSuggestAction =
  | { type: "send"; text: string }
  | { type: "event"; event: FlowSuggestEvent }
  | { type: "stopped" }
  | { type: "failed"; message: string }
  | { type: "clearProposal" }
  | { type: "reset" }

export const initialSuggestState: FlowSuggestState = { exchanges: [], working: false }

export function flowSuggestReducer(state: FlowSuggestState, action: FlowSuggestAction): FlowSuggestState {
  switch (action.type) {
    case "send":
      return { ...state, working: true, exchanges: [...state.exchanges, { ask: action.text, steps: [], text: "", done: false }] }
    case "event":
      return onEvent(state, action.event)
    case "stopped":
      return finish(state, x => ({ ...x, stopped: true, steps: settled(x.steps) }))
    case "failed":
      return finish(state, x => ({ ...x, error: action.message, steps: settled(x.steps) }))
    case "clearProposal":
      return { ...state, proposal: undefined }
    case "reset":
      return initialSuggestState
  }
}

function onEvent(state: FlowSuggestState, event: FlowSuggestEvent): FlowSuggestState {
  // Events for an exchange already stopped or failed are late arrivals and change nothing.
  if (!state.working) return state

  switch (event.type) {
    case "step":
      return update(state, x => ({ ...x, steps: upsert(x.steps, event) }))
    case "text":
      return update(state, x => ({ ...x, text: x.text + event.text }))
    case "question":
      return update(state, x => ({ ...x, question: event }))
    case "flow": {
      const proposal = { flow: event.flow, issues: event.issues, summary: event.summary }

      return { ...update(state, x => ({ ...x, proposal })), proposal }
    }
    case "error":
      return finish(state, x => ({ ...x, error: event.message, steps: settled(x.steps) }))
    case "done":
      return finish(state, x => x)
  }
}

function update(state: FlowSuggestState, change: (x: Exchange) => Exchange): FlowSuggestState {
  const last = state.exchanges.at(-1)
  if (!last) return state

  return { ...state, exchanges: [...state.exchanges.slice(0, -1), change(last)] }
}

function finish(state: FlowSuggestState, change: (x: Exchange) => Exchange): FlowSuggestState {
  if (!state.working) return state

  return { ...update(state, x => ({ ...change(x), done: true })), working: false }
}

// A step keeps its first place in the list; each event for its id replaces what it says.
function upsert(steps: SuggestStep[], step: SuggestStep): SuggestStep[] {
  const at = steps.findIndex(s => s.id === step.id)
  if (at < 0) return [...steps, step]

  return steps.map((s, i) => (i === at ? step : s))
}

// A step still running when the exchange ends will never finish, so it shows as failed rather than spinning.
const settled = (steps: SuggestStep[]) => steps.map(s => (s.status === "running" ? { ...s, status: "failed" as const } : s))

// The question still waiting for an answer: only the last exchange's, and only once it has ended.
export function openQuestion(state: FlowSuggestState): SuggestQuestion | undefined {
  const last = state.exchanges.at(-1)

  return last?.done && !last.error && !last.stopped ? last.question : undefined
}

const clip = (text: string) => text.slice(0, FLOW_SUGGEST_LIMITS.message)

// What Claude said in an exchange, as the turn sent back: its words, its question with the choices, the Flow's summary.
function reply(x: Exchange): string {
  const parts = [
    x.text.trim(),
    x.question && [x.question.text, ...(x.question.choices ?? []).map(c => `- ${c}`)].join("\n"),
    x.proposal && `Proposed a Flow: ${x.proposal.summary}`,
    x.error && `(failed: ${x.error})`,
    x.stopped && "(stopped)",
  ]

  // A turn is never empty, so user and assistant turns keep alternating.
  return parts.filter(Boolean).join("\n\n") || "(no answer)"
}

// The conversation so far plus the next message, trimmed from the front to the server's limit, always starting with the person.
export function turnsFor(state: FlowSuggestState, next: string): FlowChatTurn[] {
  const turns: FlowChatTurn[] = state.exchanges.flatMap(x => [{ role: "user" as const, text: clip(x.ask) }, { role: "assistant" as const, text: clip(reply(x)) }])
  turns.push({ role: "user", text: clip(next) })
  const kept = turns.slice(-FLOW_SUGGEST_LIMITS.turns)

  return kept[0]?.role === "assistant" ? kept.slice(1) : kept
}

// Reads a stream of JSON lines, however the chunks split them; a blank line is skipped, a line that isn't JSON throws.
export async function* readNdjson(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffered = ""

  try {
    while (true) {
      const { value, done } = await reader.read()
      buffered += decoder.decode(value, { stream: !done })
      const lines = buffered.split("\n")
      buffered = done ? "" : lines.pop()!
      for (const line of lines) {
        if (line.trim()) yield JSON.parse(line)
      }
      if (done) return
    }
  } finally {
    // Stopping early (a break, an abort) lets the connection go.
    await reader.cancel().catch(() => {})
  }
}
