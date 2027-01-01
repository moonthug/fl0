import { mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { FlowVersions, openDb } from "@fl0/db"
import { FLOW_FORMAT, validateFlow, type FlowSuggestEvent } from "@fl0/graph"
import { describe, expect, it, vi } from "vitest"
import { z } from "zod"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"
import { SuggestError } from "./suggest.ts"
import { FLOW_REPAIR_ROUNDS, GRID_X, claudeFlowSuggest, layOut, parseFlowAnswer, shapeDraft, unportedEdges, type FlowCall, type FlowSuggestFn } from "./suggest-flow.ts"

const adapters = { github: { ops: { comment: { input: z.object({ repo: z.string(), number: z.string(), body: z.string() }) } }, triggers: { "pr.opened": { config: z.object({}) } } } }

// What Claude drafts for "when a PR is opened, run the tests and comment the result", before fl0 sets id, version and positions.
const draft = () => ({
  id: "pr-tests",
  name: "PR tests",
  policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "opened", label: "PR opened", source: "adapter", adapter: "github", event: "pr.opened" },
    { type: "gate", id: "tests", label: "Run the tests", cmd: ["npm", "test"] },
    { type: "store", id: "pass-note", label: "Say they pass", adapter: "github", op: "comment", args: { repo: "acme/widgets", number: "{{trigger.number}}", body: "Tests pass" } },
    { type: "store", id: "fail-note", label: "Say they fail", adapter: "github", op: "comment", args: { repo: "acme/widgets", number: "{{trigger.number}}", body: "{{nodes.tests.output.stdout}}" } },
    { type: "end", id: "done", label: "Done" },
  ],
  edges: [
    { id: "opened-tests", from: { node: "opened", port: "out" }, to: { node: "tests", port: "in" } },
    { id: "tests-pass", from: { node: "tests", port: "pass" }, to: { node: "pass-note", port: "in" } },
    { id: "tests-fail", from: { node: "tests", port: "fail" }, to: { node: "fail-note", port: "in" } },
    { id: "pass-done", from: { node: "pass-note", port: "out" }, to: { node: "done", port: "in" } },
    { id: "fail-done", from: { node: "fail-note", port: "out" }, to: { node: "done", port: "in" } },
  ],
})

const answer = (body: unknown, prose = "I'll run the tests on each new PR and comment either way.") => `${prose}\n\n\`\`\`json\n${JSON.stringify(body)}\n\`\`\``
const flowAnswer = (flow: unknown, summary = "Runs the tests on each new PR and comments the result.") => answer({ kind: "flow", summary, flow })

// A fake Claude that gives the answers in order, streaming each one's text in two pieces as the SDK would.
function scripted(...texts: string[]) {
  return vi.fn<FlowSuggestFn>(async ({ onText }: FlowCall) => {
    const text = texts.shift()
    if (text === undefined) throw new Error("Claude was called more often than the test expects")
    onText(text.slice(0, 10))
    onText(text.slice(10))

    return { text, costUsd: 0.01 }
  })
}

function setup(claude?: FlowSuggestFn) {
  const dir = mkdtempSync(join(tmpdir(), "fl0-suggest-flow-"))
  const flows = new FlowFolder(dir, () => [], adapters)
  const app = createApp({ flows, versions: new FlowVersions(openDb(":memory:")), skills: () => [], suggestFlow: claude && { claude, adapters } })

  return { dir, app }
}

const turn = (text: string) => ({ role: "user" as const, text })
const request = { turns: [turn("when a pull request is opened, run the tests and comment the result")], model: "claude-haiku-5-5" }

const post = (app: ReturnType<typeof createApp>, body: unknown) =>
  app.request("/api/suggest/flow", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } })

async function events(res: Response): Promise<FlowSuggestEvent[]> {
  expect(res.headers.get("content-type")).toMatch(/^application\/x-ndjson/)
  const text = await res.text()

  return text.trim().split("\n").map(line => JSON.parse(line) as FlowSuggestEvent)
}

const only = <T extends FlowSuggestEvent["type"]>(list: FlowSuggestEvent[], type: T) => list.filter((e): e is Extract<FlowSuggestEvent, { type: T }> => e.type === type)
const prose = (list: FlowSuggestEvent[]) => only(list, "text").map(e => e.text).join("")
const lastStatus = (list: FlowSuggestEvent[], id: string) => only(list, "step").filter(s => s.id === id).at(-1)

describe("POST /api/suggest/flow", () => {
  it("streams its steps and plan, then a Flow that validates, with a free id, version 0 and a left-to-right layout", async () => {
    const claude = scripted(flowAnswer(draft()))
    const { dir, app } = setup(claude)
    // Any file takes its id, even one that doesn't load.
    writeFileSync(join(dir, "pr-tests.json"), "{}")
    const list = await events(await post(app, request))

    expect(only(list, "step").map(s => `${s.id}:${s.status}`)).toEqual(["read:running", "read:done", "draft:running", "draft:done", "check:running", "check:done"])
    expect(prose(list)).toBe("I'll run the tests on each new PR and comment either way.")
    expect(list.at(-1)).toEqual({ type: "done" })
    const [flow] = only(list, "flow")
    expect(flow!.issues).toEqual([])
    expect(flow!.summary).toMatch(/comments the result/)
    expect(flow!.flow.id).toBe("pr-tests-2")
    expect(flow!.flow.version).toBe(0)
    expect(validateFlow(flow!.flow, { skills: [], adapters }).ok).toBe(true)
    const at = Object.fromEntries(flow!.flow.nodes.map(n => [n.id, [n.x, n.y]]))
    expect(at).toEqual({ opened: [0, 0], tests: [GRID_X, 0], "pass-note": [2 * GRID_X, 0], "fail-note": [2 * GRID_X, 220], done: [3 * GRID_X, 0] })
  })

  it("gives Claude the rules, the adapters' ops and triggers, and the model asked for", async () => {
    const claude = scripted(flowAnswer(draft()))
    const { app } = setup(claude)
    await events(await post(app, request))

    const call = claude.mock.calls[0]![0]
    expect(call.model).toBe("claude-haiku-5-5")
    expect(call.budgetUsd).toBe(1)
    expect(call.system).toContain("Every branch ends in an End")
    expect(call.system).toContain("- gate: pass, fail")
    expect(call.prompt).toContain("run the tests and comment the result")
  })

  it("asks a question, with its choices, when the request is too vague", async () => {
    const claude = scripted(answer({ kind: "question", question: "Where do the tickets come from?", choices: ["GitHub issues", "The issue tracker"] }, "I need to know where the work starts."))
    const { app } = setup(claude)
    const list = await events(await post(app, { ...request, turns: [turn("automate my tickets")] }))

    expect(only(list, "question")).toEqual([{ type: "question", id: "q-1", text: "Where do the tickets come from?", choices: ["GitHub issues", "The issue tracker"] }])
    expect(only(list, "flow")).toEqual([])
    expect(lastStatus(list, "draft")).toMatchObject({ status: "done", detail: "a question first" })
    expect(list.at(-1)).toEqual({ type: "done" })
  })

  it("doesn't let Claude ask again once two questions are answered, and asks it to build instead", async () => {
    const claude = scripted(answer({ kind: "question", question: "And which repo?" }), flowAnswer(draft()))
    const { app } = setup(claude)
    const turns = [turn("automate my tickets"), { role: "assistant", text: "Where from?" }, turn("GitHub"), { role: "assistant", text: "Which branch?" }, turn("main")]
    const list = await events(await post(app, { ...request, turns }))

    expect(only(list, "question")).toEqual([])
    expect(only(list, "flow")[0]!.issues).toEqual([])
    expect(claude.mock.calls[0]![0].prompt).toContain("Don't ask anything more")
    expect(claude.mock.calls[1]![0].prompt).toContain("you may not ask anything more")
  })

  it("sends a draft back when an edge leaves a gate without a port, rather than guessing it", async () => {
    const broken = draft()
    broken.edges = broken.edges.map(e => (e.from.port === "fail" ? { ...e, from: { node: "tests" }, when: "output.exitCode != 0" } : e)) as typeof broken.edges
    const claude = scripted(flowAnswer({ ...broken, format: 1 }), flowAnswer(draft()))
    const { app } = setup(claude)
    const list = await events(await post(app, request))

    expect(claude).toHaveBeenCalledTimes(2)
    expect(claude.mock.calls[1]![0].prompt).toContain("edge tests-fail leaves a gate without a port: set its from.port to pass or fail")
    expect(only(list, "flow")[0]).toMatchObject({ issues: [], flow: { format: FLOW_FORMAT } })
  })

  it("sends an invalid draft back to Claude with its issues, and returns the repaired Flow", async () => {
    const broken = draft()
    broken.edges = broken.edges.filter(e => e.id !== "fail-done")
    const claude = scripted(flowAnswer(broken), flowAnswer(draft()))
    const { app } = setup(claude)
    const list = await events(await post(app, request))

    expect(claude).toHaveBeenCalledTimes(2)
    expect(claude.mock.calls[1]![0].prompt).toContain("fail-note has nowhere to go")
    expect(claude.mock.calls[1]![0].budgetUsd).toBeCloseTo(0.99)
    expect(lastStatus(list, "check")).toMatchObject({ status: "failed", detail: "1 issue" })
    expect(only(list, "step").find(s => s.id === "fix-1")).toMatchObject({ label: "Fixing 1 issue", detail: `round 1 of ${FLOW_REPAIR_ROUNDS}` })
    expect(lastStatus(list, "check-1")).toMatchObject({ status: "done", detail: "valid" })
    expect(only(list, "flow")[0]!.issues).toEqual([])
    expect(prose(list)).toContain("\n\nI'll run")
  })

  it("stops repairing after its last round and returns the last draft with the issues left", async () => {
    const broken = draft()
    broken.edges = broken.edges.filter(e => e.id !== "fail-done")
    const claude = scripted(...Array.from({ length: FLOW_REPAIR_ROUNDS + 1 }, () => flowAnswer(broken)))
    const { app } = setup(claude)
    const list = await events(await post(app, request))

    expect(claude).toHaveBeenCalledTimes(FLOW_REPAIR_ROUNDS + 1)
    const [flow] = only(list, "flow")
    expect(flow!.issues).toEqual([{ path: "nodes.fail-note", message: "fail-note has nowhere to go; add an End" }])
    expect(flow!.flow.nodes.map(n => n.id)).toContain("fail-note")
    expect(list.at(-1)).toEqual({ type: "done" })
  })

  it("repairs an answer it can't read", async () => {
    const claude = scripted("Here is your Flow, I think.", flowAnswer(draft()))
    const { app } = setup(claude)
    const list = await events(await post(app, request))

    expect(lastStatus(list, "draft")).toMatchObject({ status: "failed", detail: "answer unreadable" })
    expect(claude.mock.calls[1]![0].prompt).toContain("couldn't be used")
    expect(only(list, "flow")[0]!.issues).toEqual([])
  })

  it("edits the Flow on the canvas, keeping its id, version, node ids and their positions", async () => {
    const current = validateFlow({ ...draft(), id: "my-draft", version: 3, nodes: draft().nodes.map((n, i) => ({ ...n, x: 40 * i, y: 7 })) })
    if (!current.ok) throw new Error("fixture is invalid")
    const changed = draft()
    changed.nodes.push({ type: "end", id: "failed", label: "Failed" } as never)
    changed.edges[4] = { id: "fail-done", from: { node: "fail-note", port: "out" }, to: { node: "failed", port: "in" } }
    const claude = scripted(flowAnswer(changed))
    const { app } = setup(claude)
    const list = await events(await post(app, { ...request, turns: [turn("end the failing branch in its own End")], flow: current.flow }))

    expect(claude.mock.calls[0]![0].prompt).toContain("\"id\":\"my-draft\"")
    const flow = only(list, "flow")[0]!.flow
    expect(flow.id).toBe("my-draft")
    expect(flow.version).toBe(3)
    expect(flow.nodes.map(n => n.id)).toEqual(["opened", "tests", "pass-note", "fail-note", "done", "failed"])
    expect(flow.nodes.find(n => n.id === "tests")).toMatchObject({ x: 40, y: 7 })
  })

  it("sends Claude's failure as an error event in plain words", async () => {
    const { app } = setup(async () => {
      throw new SuggestError("Claude couldn't be reached: connection refused")
    })
    const list = await events(await post(app, request))

    expect(lastStatus(list, "draft")).toMatchObject({ status: "failed" })
    expect(list.at(-1)).toEqual({ type: "error", message: "Claude couldn't be reached: connection refused" })
  })

  it("never shows an unexpected error's own message", async () => {
    const { app } = setup(async () => {
      throw new Error("ECONNRESET at /secret/path with key sk-ant-123")
    })
    const list = await events(await post(app, request))

    expect(list.at(-1)).toEqual({ type: "error", message: "Claude couldn't be reached" })
  })

  it("refuses a body that isn't a request, an unknown model, and a request that doesn't end with the person", async () => {
    const claude = scripted()
    const { app } = setup(claude)
    const cases: [unknown, RegExp][] = [
      ["{nope", /not JSON/],
      [{ turns: [], model: "claude-haiku-5-5" }, /turns/],
      [{ ...request, model: "gpt-5" }, /model must be one of claude-fable-5-2/],
      [{ ...request, turns: [...request.turns, { role: "assistant", text: "ok" }] }, /last turn must be the person's/],
      [{ ...request, flow: "a flow" }, /flow: must be a Flow object/],
    ]
    for (const [body, error] of cases) {
      const res = await post(app, body)
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: string }).error).toMatch(error)
    }
    expect(claude).not.toHaveBeenCalled()
  })

  it("answers 503 when no Claude is set up", async () => {
    const res = await post(setup().app, request)

    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: "generating a Flow isn't set up on this server" })
  })

  it("writes nothing to the flows folder", async () => {
    const { dir, app } = setup(scripted(flowAnswer(draft())))
    await events(await post(app, request))

    expect(readdirSync(dir)).toEqual([])
  })

  it("stops Claude when the client goes away", async () => {
    let seen: AbortSignal | undefined
    const { app } = setup(({ signal }) => {
      seen = signal

      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new SuggestError("stopped"))))
    })
    const res = await post(app, request)
    const reader = res.body!.getReader()
    await reader.read()
    await reader.cancel()

    expect(seen?.aborted).toBe(true)
  })
})

describe("reading Claude's answer", () => {
  it("takes the last json block and the prose before it", () => {
    const read = parseFlowAnswer("Plan here.\n\n```json\n{\"kind\":\"question\",\"question\":\"Which repo?\"}\n```")

    expect(read).toEqual({ ok: true, prose: "Plan here.", answer: { kind: "question", question: "Which repo?" } })
  })

  it("says what is wrong with an answer it can't use", () => {
    expect(parseFlowAnswer("no json")).toMatchObject({ ok: false, error: "the answer held no JSON block" })
    expect(parseFlowAnswer("```json\n{oops}\n```")).toMatchObject({ ok: false, error: expect.stringMatching(/isn't valid JSON/) })
    expect(parseFlowAnswer("```json\n{\"kind\":\"poem\"}\n```")).toMatchObject({ ok: false, error: expect.stringMatching(/isn't a question or a Flow/) })
  })
})

// An edge as a draft links two nodes; the layout reads nothing else of it.
const link = (from: string, to: string) => ({ from: { node: from }, to: { node: to } })

describe("laying a draft out", () => {
  it("puts a loop's target before its source, and an End reached only by the run's error edge last", () => {
    const at = layOut(
      [{ id: "start" }, { id: "build" }, { id: "check" }, { id: "done" }, { id: "oops" }],
      [link("start", "build"), link("build", "check"), { ...link("check", "build"), maxTraversals: 3 }, link("check", "done"), link("run", "oops")],
    )

    expect([...at.entries()].map(([id, p]) => `${id}:${p.x / GRID_X}`)).toEqual(["start:0", "build:1", "check:2", "done:3", "oops:3"])
  })
})

describe("shaping a draft", () => {
  const at = { x: 0, y: 0 }
  // A decision's edges each with a `when` that restates its port, which the first migration would drop.
  const drafted = (format?: number) => ({
    ...(format !== undefined && { format }),
    id: "sort",
    name: "Sort",
    policy: { budgetUsd: 1 },
    nodes: [
      { id: "start", type: "trigger", label: "Go", source: "manual" },
      { id: "ok", type: "decision", label: "Ok?", mode: "expr", expr: "trigger.ok" },
      { id: "good", type: "end", label: "Good" },
      { id: "bad", type: "end", label: "Bad" },
    ],
    edges: [
      { id: "s-ok", from: { node: "start", port: "out" }, to: { node: "ok", port: "in" } },
      { id: "ok-good", from: { node: "ok", port: "yes" }, to: { node: "good", port: "in" }, when: "output = true" },
      { id: "ok-bad", from: { node: "ok", port: "no" }, to: { node: "bad", port: "in" }, when: "output = false" },
    ],
  })

  it.each([undefined, 1, 2, 99])("sets the current format over a format of %s the model gave, so the draft is not migrated", format => {
    const base = { id: "sort", version: 3, format: 2, nodes: [{ id: "start", ...at }] }
    const shaped = shapeDraft(drafted(format), base, [])

    expect(shaped.format).toBe(FLOW_FORMAT)
    // No migration ran: the edges are as the model drafted them.
    const result = validateFlow(shaped)
    expect(result.ok && result.flow.edges.map(e => e.when)).toEqual([undefined, "output = true", "output = false"])
  })

  it("sets it on a draft with no nodes too", () => {
    expect(shapeDraft({ name: "Empty", format: 1 }, undefined, []).format).toBe(FLOW_FORMAT)
  })
})

describe("a draft's edges without a port", () => {
  const nodes = [
    { id: "start", type: "trigger" }, { id: "ok", type: "decision" }, { id: "check", type: "gate" }, { id: "ask", type: "human" }, { id: "work", type: "agent" }, { id: "done", type: "end" },
  ]
  const issues = (edges: unknown[]) => unportedEdges({ nodes, edges })

  it("are issues when they leave a gate, decision or human node, naming the ports to choose from", () => {
    expect(issues([{ id: "ok-done", ...link("ok", "done"), when: "output = false" }, { id: "check-done", ...link("check", "done") }, { id: "ask-done", ...link("ask", "done") }])).toEqual([
      { path: "edges.ok-done.from.port", message: "edge ok-done leaves a decision without a port: set its from.port to yes or no" },
      { path: "edges.check-done.from.port", message: "edge check-done leaves a gate without a port: set its from.port to pass or fail" },
      { path: "edges.ask-done.from.port", message: "edge ask-done leaves a human without a port: set its from.port to answered or timeout" },
    ])
  })

  it("are fine from a node with one port, from the run, and once they name a port", () => {
    expect(issues([{ id: "a", ...link("start", "ok") }, { id: "b", ...link("work", "done") }, { id: "c", ...link("run", "done") }, { id: "d", from: { node: "ok", port: "no" }, to: { node: "done" } }, { id: "e", ...link("nowhere", "done") }])).toEqual([])
    expect(unportedEdges({ name: "Empty" })).toEqual([])
  })
})

describe("claudeFlowSuggest", () => {
  const options = { system: "sys", prompt: "go", model: "claude-haiku-5-5", budgetUsd: 0.4 }
  const run = (messages: SDKMessage[], seen: Options[] = []) => claudeFlowSuggest(async function* (p) {
    seen.push(p.options!)
    yield* messages
  })

  it("streams text deltas, returns the answer and its cost, and runs Claude without tools, settings or a saved session", async () => {
    const seen: Options[] = []
    const deltas: string[] = []
    const result = await run([
      { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } } } as unknown as SDKMessage,
      { type: "result", subtype: "success", is_error: false, result: "Hello", total_cost_usd: 0.02 } as unknown as SDKMessage,
    ], seen)({ ...options, signal: new AbortController().signal, onText: d => deltas.push(d) })

    expect(result).toEqual({ text: "Hello", costUsd: 0.02 })
    expect(deltas).toEqual(["Hel"])
    expect(seen[0]).toMatchObject({ model: "claude-haiku-5-5", systemPrompt: "sys", tools: [], maxTurns: 1, maxBudgetUsd: 0.4, settingSources: [], persistSession: false, includePartialMessages: true })
  })

  it("says plainly when the budget ran out", async () => {
    const call = run([{ type: "result", subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 1 } as unknown as SDKMessage])

    await expect(call({ ...options, signal: new AbortController().signal, onText: () => {} })).rejects.toThrow(/reached the \$1 limit/)
  })
})
