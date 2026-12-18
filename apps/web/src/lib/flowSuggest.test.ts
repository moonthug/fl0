import { FLOW_SUGGEST_LIMITS, type Flow, type FlowSuggestEvent } from "@fl0/graph"
import { afterEach, describe, expect, it, vi } from "vitest"
import { api } from "./api.ts"
import { emptyFlow } from "./draft.ts"
import { flowSuggestReducer, initialSuggestState, openQuestion, readNdjson, turnsFor, type FlowSuggestAction, type FlowSuggestState } from "./flowSuggest.ts"

const flow: Flow = { ...emptyFlow(), id: "pr-checks", name: "PR checks" }

const run = (actions: FlowSuggestAction[], from: FlowSuggestState = initialSuggestState) => actions.reduce(flowSuggestReducer, from)
const events = (...list: FlowSuggestEvent[]): FlowSuggestAction[] => list.map(event => ({ type: "event", event }))

describe("flowSuggestReducer", () => {
  it("keeps each step in its first place with its latest status, and joins the text", () => {
    const state = run([
      { type: "send", text: "run the tests on each pull request" },
      ...events(
        { type: "step", id: "read", label: "Reading the adapters", status: "running" },
        { type: "text", text: "I'll start from " },
        { type: "step", id: "check", label: "Checking the Flow", status: "running" },
        { type: "step", id: "read", label: "Reading the adapters", status: "done", detail: "github" },
        { type: "text", text: "a pull request trigger." },
      ),
    ])

    const [x] = state.exchanges
    expect(state.working).toBe(true)
    expect(x!.steps.map(s => [s.id, s.status])).toEqual([["read", "done"], ["check", "running"]])
    expect(x!.text).toBe("I'll start from a pull request trigger.")
  })

  it("previews the latest Flow until it is cleared", () => {
    const state = run([
      { type: "send", text: "a Flow" },
      ...events({ type: "flow", flow, issues: [], summary: "Runs the tests" }, { type: "done" }),
    ])

    expect(state.working).toBe(false)
    expect(state.proposal?.flow).toBe(flow)
    expect(run([{ type: "clearProposal" }], state).proposal).toBeUndefined()
  })

  it("offers the question only once its exchange has ended, and not after a new message", () => {
    const asked = run([
      { type: "send", text: "a Flow" },
      ...events({ type: "question", id: "q1", text: "Which repo?", choices: ["acme/widgets", "Another"] }),
    ])
    expect(openQuestion(asked)).toBeUndefined()

    const ended = run(events({ type: "done" }), asked)
    expect(openQuestion(ended)?.id).toBe("q1")
    expect(openQuestion(run([{ type: "send", text: "acme/widgets" }], ended))).toBeUndefined()
  })

  it("ends on an error, marking steps still running as failed, and ignores what arrives after", () => {
    const state = run([
      { type: "send", text: "a Flow" },
      ...events({ type: "step", id: "check", label: "Checking", status: "running" }, { type: "error", message: "over budget" }, { type: "text", text: "late" }),
    ])

    expect(state.working).toBe(false)
    expect(state.exchanges[0]).toMatchObject({ error: "over budget", text: "", done: true })
    expect(state.exchanges[0]!.steps[0]!.status).toBe("failed")
  })

  it("marks a stopped exchange, and a failure after the stop changes nothing", () => {
    const state = run([{ type: "send", text: "a Flow" }, { type: "stopped" }, { type: "failed", message: "aborted" }])

    expect(state.exchanges[0]).toMatchObject({ stopped: true, done: true })
    expect(state.exchanges[0]!.error).toBeUndefined()
  })

  it("starts over on reset", () => {
    expect(run([{ type: "send", text: "a Flow" }, { type: "reset" }])).toEqual(initialSuggestState)
  })
})

describe("turnsFor", () => {
  it("sends back what Claude said, asked and proposed, ending with the new message", () => {
    const state = run([
      { type: "send", text: "a Flow" },
      ...events({ type: "text", text: "Sure." }, { type: "question", id: "q", text: "Which repo?", choices: ["acme/widgets"] }, { type: "done" }),
      { type: "send", text: "acme/widgets" },
      ...events({ type: "flow", flow, issues: [], summary: "Runs the tests" }, { type: "done" }),
    ])

    expect(turnsFor(state, "simpler")).toEqual([
      { role: "user", text: "a Flow" },
      { role: "assistant", text: "Sure.\n\nWhich repo?\n- acme/widgets" },
      { role: "user", text: "acme/widgets" },
      { role: "assistant", text: "Proposed a Flow: Runs the tests" },
      { role: "user", text: "simpler" },
    ])
  })

  it("never sends an empty turn, more turns than the server takes, or a first turn that isn't the person's", () => {
    const stopped = run([{ type: "send", text: "a Flow" }, { type: "stopped" }])
    expect(turnsFor(stopped, "again")[1]).toEqual({ role: "assistant", text: "(stopped)" })

    const long = Array.from({ length: 30 }).reduce<FlowSuggestState>(s => run([{ type: "send", text: "more" }, ...events({ type: "done" })], s), initialSuggestState)
    const turns = turnsFor(long, "last")
    expect(turns.length).toBeLessThanOrEqual(FLOW_SUGGEST_LIMITS.turns)
    expect(turns[0]!.role).toBe("user")
    expect(turns.at(-1)).toEqual({ role: "user", text: "last" })
  })
})

// A body that arrives in exactly these pieces.
const chunked = (...parts: string[]) => new ReadableStream<Uint8Array>({
  start(c) {
    for (const p of parts) c.enqueue(new TextEncoder().encode(p))
    c.close()
  },
})

const collect = async <T>(gen: AsyncIterable<T>) => {
  const out: T[] = []
  for await (const x of gen) out.push(x)

  return out
}

describe("readNdjson", () => {
  it("joins lines split across chunks, skips blank lines, and reads a last line with no newline", async () => {
    const body = chunked('{"type":"st', 'ep","id":"a"}\n\n{"type":"te', 'xt","text":"é"}\n{"type":"done"}')

    expect(await collect(readNdjson(body))).toEqual([{ type: "step", id: "a" }, { type: "text", text: "é" }, { type: "done" }])
  })

  it("reads a character split across chunks", async () => {
    const bytes = new TextEncoder().encode('{"text":"é"}\n')
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes.slice(0, 10)); c.enqueue(bytes.slice(10)); c.close() } })

    expect(await collect(readNdjson(body))).toEqual([{ text: "é" }])
  })
})

describe("api.suggestFlow", () => {
  afterEach(() => vi.unstubAllGlobals())

  const request = { turns: [{ role: "user" as const, text: "a Flow" }], model: "claude-haiku-5-5" as const }

  it("POSTs the request and yields the events streamed back", async () => {
    const fetch = vi.fn(async () => new Response(chunked('{"type":"text","text":"hi"}\n{"type":"do', 'ne"}\n'), { status: 200 }))
    vi.stubGlobal("fetch", fetch)

    expect(await collect(api.suggestFlow(request))).toEqual([{ type: "text", text: "hi" }, { type: "done" }])
    expect(fetch).toHaveBeenCalledWith("/api/suggest/flow", expect.objectContaining({ method: "POST", body: JSON.stringify(request) }))
  })

  it("turns a refusal into one error event", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "the model must be one of …" }), { status: 400 })))

    expect(await collect(api.suggestFlow(request))).toEqual([{ type: "error", message: "the model must be one of …" }])
  })

  it("stops when the signal aborts", async () => {
    const controller = new AbortController()
    // A body that never ends, cut short by the abort as fetch's own would be.
    vi.stubGlobal("fetch", vi.fn(async (_: string, init: RequestInit) => new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"type":"text","text":"a"}\n'))
        init.signal!.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")))
      },
    }))))

    const seen: unknown[] = []
    await expect((async () => {
      for await (const e of api.suggestFlow(request, controller.signal)) {
        seen.push(e)
        controller.abort()
      }
    })()).rejects.toThrow("aborted")
    expect(seen).toEqual([{ type: "text", text: "a" }])
  })
})
