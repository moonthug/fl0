import type { Project } from "./project.ts"
import { describe, expect, it, vi } from "vitest"
import { ApiError, type Client } from "./client.ts"
import { createTools, followRun, type Tool } from "./tools.ts"

const client = (over: Partial<Client> = {}): Client => ({
  listFlows: vi.fn(async () => []),
  startRun: vi.fn(async () => ({ runId: "r1" })),
  getRun: vi.fn(async () => ({ id: "r1", flowId: "a", flowVersion: 1, status: "running", startedAt: "t0", events: [] })),
  listRuns: vi.fn(async () => []),
  answer: vi.fn(async () => ({ runId: "r1" })),
  saveFlow: vi.fn(async () => ({ id: "a", ok: true as const, flow: { id: "a", version: 2 } })),
  ...over,
})

const tool = (tools: Tool[], name: string) => tools.find(t => t.name === name)!

// What a tool said, read back from its one text block.
const said = (result: Awaited<ReturnType<Tool["handler"]>>) => JSON.parse(result.content[0]!.text)

const at = (seq: number) => ({ runId: "r1", seq, at: `t${seq}` })

const project: Project = { up: async network => (network ? "fl0 is up for the network" : "fl0 is up"), down: async () => { throw new Error("can't stop fl0") } }

describe("the fl0 tools", () => {
  it("are the ones the commands use, each described", () => {
    const tools = createTools(client(), project)

    expect(tools.map(t => t.name)).toEqual(["up", "down", "list_flows", "start_run", "get_run", "answer", "save_flow"])
    for (const t of tools) expect(t.description.length).toBeGreaterThan(20)
  })

  it("speak of Flows and Runs, never workflows, jobs or steps", () => {
    for (const t of createTools(client(), project)) expect(t.description).not.toMatch(/workflow|pipeline|job|step/i)
  })

  it("list_flows lists the Flows", async () => {
    const c = client({ listFlows: vi.fn(async () => [{ id: "a", ok: true, name: "A" }]) })

    expect(said(await tool(createTools(c, project), "list_flows").handler({}))).toEqual([{ id: "a", ok: true, name: "A" }])
  })

  it("start_run starts the Flow with its trigger", async () => {
    const c = client()

    const result = await tool(createTools(c, project), "start_run").handler({ flowId: "a", trigger: { ticket: "FL0-1" } })

    expect(c.startRun).toHaveBeenCalledWith("a", { ticket: "FL0-1" })
    expect(said(result)).toEqual({ runId: "r1" })
  })

  it("get_run with no id lists the latest Runs", async () => {
    const runs = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, flowId: "a", flowVersion: 1, status: "succeeded", startedAt: "t" }))
    const c = client({ listRuns: vi.fn(async () => runs) })

    const result = said(await tool(createTools(c, project), "get_run").handler({}))

    expect(result.runs.map((r: { id: string }) => r.id)).toEqual(runs.slice(0, 10).map(r => r.id))
    expect(c.getRun).not.toHaveBeenCalled()
  })

  it("get_run brings out the Node that waits, with its question and options", async () => {
    const options = { kind: "choice", choices: ["ship", "hold"] }
    const events = [
      { kind: "run.started", ...at(1), flowId: "a", flowVersion: 1, trigger: { big: "x".repeat(5000) } },
      { kind: "node.started", ...at(2), nodeId: "ask" },
      { kind: "node.waiting", ...at(3), nodeId: "ask", until: "t9", question: "Ship it?", options },
      { kind: "run.waiting", ...at(4), nodeIds: ["ask"] },
    ]
    const c = client({ getRun: vi.fn(async () => ({ id: "r1", flowId: "a", flowVersion: 1, status: "waiting", startedAt: "t1", events })) })

    const result = said(await tool(createTools(c, project), "get_run").handler({ runId: "r1" }))

    expect(c.getRun).toHaveBeenCalledWith("r1")
    expect(result).toMatchObject({ id: "r1", flowId: "a", status: "waiting", waiting: [{ nodeId: "ask", question: "Ship it?", options, until: "t9" }], failures: [] })
    expect(result.events).toBeUndefined()
    expect(JSON.stringify(result).length).toBeLessThan(2000)
  })

  it("get_run no longer lists a Node once it is answered", () => {
    const events = [
      { kind: "node.waiting", ...at(1), nodeId: "ask", until: "t9", question: "Ship it?" },
      { kind: "node.answered", ...at(2), nodeId: "ask", answer: "yes" },
      { kind: "node.finished", ...at(3), nodeId: "ask", output: { answer: "yes" }, costUsd: 0 },
      { kind: "run.finished", ...at(4), status: "succeeded" },
    ]

    expect(followRun({ id: "r1", flowId: "a", flowVersion: 1, status: "succeeded", startedAt: "t1", finishedAt: "t4", events })).toMatchObject({ status: "succeeded", finishedAt: "t4", waiting: [] })
  })

  it("get_run follows a retried Run past the run.finished from before its retry", () => {
    const events = [
      { kind: "node.waiting", ...at(1), nodeId: "old", until: "t5", question: "Old?" },
      { kind: "run.finished", ...at(2), status: "stopped", reason: "stopped by alex" },
      { kind: "run.retried", ...at(3), from: "old", by: "alex" },
      { kind: "node.waiting", ...at(4), nodeId: "ask", until: "t9", question: "Ship it?" },
    ]
    const result = followRun({ id: "r1", flowId: "a", flowVersion: 1, status: "waiting", startedAt: "t1", events })

    expect(result.waiting).toEqual([{ nodeId: "ask", question: "Ship it?", until: "t9" }])
    expect(result).not.toHaveProperty("reason")
  })

  it("get_run lists a Node that waits a second time", () => {
    const events = [
      { kind: "node.waiting", ...at(1), nodeId: "ask", until: "t5", question: "First?" },
      { kind: "node.answered", ...at(2), nodeId: "ask", answer: "no" },
      { kind: "node.waiting", ...at(3), nodeId: "ask", until: "t9", question: "Second?" },
    ]

    expect(followRun({ id: "r1", flowId: "a", flowVersion: 1, status: "waiting", startedAt: "t1", events }).waiting).toEqual([{ nodeId: "ask", question: "Second?", until: "t9" }])
  })

  it("get_run lists no waiting Node once the Run is finished", () => {
    const events = [
      { kind: "node.waiting", ...at(1), nodeId: "ask", until: "t9", question: "Ship it?" },
      { kind: "run.finished", ...at(2), status: "stopped", reason: "stopped by hand" },
    ]

    expect(followRun({ id: "r1", flowId: "a", flowVersion: 1, status: "stopped", startedAt: "t1", events })).toMatchObject({ waiting: [], reason: "stopped by hand" })
  })

  it("get_run reports a failed Run with the Node that failed and why", () => {
    const events = [
      { kind: "node.started", ...at(1), nodeId: "build" },
      { kind: "node.failed", ...at(2), nodeId: "build", reason: "exit 1", cause: "script:exit" },
      { kind: "run.finished", ...at(3), status: "failed", reason: "build failed" },
    ]

    const result = followRun({ id: "r1", flowId: "a", flowVersion: 1, status: "failed", startedAt: "t1", finishedAt: "t3", events })

    expect(result).toMatchObject({ status: "failed", reason: "build failed", failures: [{ nodeId: "build", reason: "exit 1", cause: "script:exit" }] })
  })

  it("get_run shows only the last few events, without logs or outputs", () => {
    const events = [
      ...Array.from({ length: 30 }, (_, i) => ({ kind: "node.log", ...at(i + 1), nodeId: "build", entry: { kind: "text", text: "noise" } })),
      ...Array.from({ length: 12 }, (_, i) => ({ kind: "node.finished", ...at(i + 31), nodeId: `n${i}`, output: { big: "x".repeat(5000) }, costUsd: 0.1, port: "out" })),
    ]

    const { recent } = followRun({ id: "r1", flowId: "a", flowVersion: 1, status: "running", startedAt: "t1", events })

    expect(recent).toHaveLength(10)
    expect(recent.at(-1)).toEqual({ seq: 42, at: "t42", kind: "node.finished", nodeId: "n11", costUsd: 0.1, port: "out" })
  })

  it("answer answers the Node as claude-code", async () => {
    const c = client()

    const result = await tool(createTools(c, project), "answer").handler({ runId: "r1", nodeId: "ask", answer: "yes" })

    expect(c.answer).toHaveBeenCalledWith("r1", "ask", "yes", "claude-code")
    expect(said(result)).toEqual({ runId: "r1" })
  })

  it("save_flow saves the Flow under its own id", async () => {
    const c = client()
    const flow = { id: "a", version: 1, nodes: [] }

    const result = await tool(createTools(c, project), "save_flow").handler({ flow })

    expect(c.saveFlow).toHaveBeenCalledWith("a", flow)
    expect(said(result)).toEqual({ id: "a", ok: true, version: 2 })
  })

  it("save_flow refuses a Flow with no id, without calling the API", async () => {
    const c = client()

    const result = await tool(createTools(c, project), "save_flow").handler({ flow: { name: "A" } })

    expect(result.isError).toBe(true)
    expect(c.saveFlow).not.toHaveBeenCalled()
  })

  it("gives an API error back as an error result, with its issues", async () => {
    const issues = [{ path: "nodes.0.id", message: "must be unique" }]
    const c = client({ saveFlow: vi.fn(async () => { throw new ApiError("not a valid flow", 422, issues) }) })

    const result = await tool(createTools(c, project), "save_flow").handler({ flow: { id: "a" } })

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toContain("not a valid flow")
    expect(result.content[0]!.text).toContain("nodes.0.id: must be unique")
  })

  it("gives any other failure back as an error result too", async () => {
    const c = client({ listFlows: vi.fn(async () => { throw new Error("boom") }) })

    const result = await tool(createTools(c, project), "list_flows").handler({})

    expect(result).toEqual({ isError: true, content: [{ type: "text", text: "boom" }] })
  })

  it("starts and stops the folder's fl0, passing on what the CLI said", async () => {
    const tools = createTools(client(), project)

    expect(await tool(tools, "up").handler({})).toEqual({ content: [{ type: "text", text: "fl0 is up" }] })
    expect(await tool(tools, "up").handler({ network: true })).toEqual({ content: [{ type: "text", text: "fl0 is up for the network" }] })
    expect(await tool(tools, "down").handler({})).toEqual({ isError: true, content: [{ type: "text", text: "can't stop fl0" }] })
  })
})
