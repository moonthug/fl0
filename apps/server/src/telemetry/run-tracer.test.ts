import { context, SpanStatusCode, trace } from "@opentelemetry/api"
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks"
import { InMemorySpanExporter, type ReadableSpan, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import { MemoryEventLog } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { RunTracer } from "./run-tracer.ts"

const at = { x: 0, y: 0 }
const schema = { type: "object", properties: { summary: { type: "string" } } }

const flow = Flow.parse({
  id: "smoke",
  name: "Smoke",
  version: 3,
  policy: { budgetUsd: 5 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", ...at },
    { id: "think", type: "agent", label: "Think", prompt: "Go", output: schema, model: "sonnet", ...at },
    { id: "check", type: "script", label: "Check", cmd: ["true"], ...at },
  ],
  edges: [
    { id: "s-t", from: { node: "start", port: "out" }, to: { node: "think", port: "in" } },
    { id: "t-c", from: { node: "think", port: "out" }, to: { node: "check", port: "in" } },
    { id: "c-t", from: { node: "check", port: "out" }, to: { node: "think", port: "in" }, maxTraversals: 3 },
  ],
})

const contextManager = new AsyncLocalStorageContextManager()
beforeAll(() => context.setGlobalContextManager(contextManager.enable()))
afterAll(() => {
  contextManager.disable()
  context.disable()
})

describe("RunTracer", () => {
  let exporter: InMemorySpanExporter
  let tracer: RunTracer
  let log: MemoryEventLog
  let provider: TracerProvider

  beforeEach(() => {
    exporter = new InMemorySpanExporter()
    provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    tracer = new RunTracer(provider.getTracer("fl0-test"))
    log = new MemoryEventLog()
  })

  // SimpleSpanProcessor hands spans to the exporter asynchronously.
  const flush = () => provider.forceFlush()
  const spans = () => exporter.getFinishedSpans()
  const named = (name: string) => spans().filter(s => s.name === name)
  const parentOf = (s: ReadableSpan) => s.parentSpanContext?.spanId

  function scripted(runId: string) {
    log.append({ kind: "run.started", runId, flowId: "smoke", flowVersion: 3, trigger: {} })
    tracer.trace(log, runId, flow)
    log.append({ kind: "edge.taken", runId, edgeId: "s-t", traversal: 1 })
    log.append({ kind: "node.started", runId, nodeId: "think" })
    log.append({ kind: "node.finished", runId, nodeId: "think", output: {}, costUsd: 0.25 })
    log.append({ kind: "edge.taken", runId, edgeId: "t-c", traversal: 1 })
    log.append({ kind: "node.started", runId, nodeId: "check" })
    log.append({ kind: "node.finished", runId, nodeId: "check", output: {}, costUsd: 0 })
    log.append({ kind: "edge.taken", runId, edgeId: "c-t", traversal: 1 })
    log.append({ kind: "node.started", runId, nodeId: "think" })
    log.append({ kind: "node.failed", runId, nodeId: "think", reason: "agent stopped: error_max_turns", cause: "agent:error_max_turns", costUsd: 0.5 })
    log.append({ kind: "run.finished", runId, status: "failed", reason: "think: agent stopped" })
  }

  it("builds one run span with a child span per node execution", async () => {
    scripted("r1")
    await flush()

    const [run] = named("fl0.run smoke")
    expect(run).toBeDefined()
    expect(parentOf(run!)).toBeUndefined()
    expect(run!.attributes).toMatchObject({ "fl0.run.id": "r1", "fl0.flow.id": "smoke", "fl0.flow.version": 3 })
    expect(run!.status.code).toBe(SpanStatusCode.ERROR)

    const nodes = spans().filter(s => s !== run)
    expect(nodes.map(s => s.name)).toEqual(["invoke_agent think", "fl0.node check", "invoke_agent think"])
    for (const s of nodes) {
      expect(parentOf(s)).toBe(run!.spanContext().spanId)
      expect(s.spanContext().traceId).toBe(run!.spanContext().traceId)
      expect(s.attributes).toMatchObject({ "fl0.run.id": "r1", "fl0.flow.id": "smoke", "fl0.flow.version": 3 })
      expect(s.attributes["fl0.cost.usd"]).toBeTypeOf("number")
    }
  })

  it("gives agent nodes the GenAI agent attributes and every node its type and cost", async () => {
    scripted("r1")
    await flush()
    const [think, check, again] = spans().filter(s => s.name !== "fl0.run smoke")

    expect(think!.attributes).toMatchObject({
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "think",
      "gen_ai.request.model": "sonnet",
      "fl0.node.id": "think",
      "fl0.node.type": "agent",
      "fl0.cost.usd": 0.25,
    })
    expect(check!.attributes).toMatchObject({ "fl0.node.type": "script", "fl0.cost.usd": 0 })
    expect(check!.attributes).not.toHaveProperty("gen_ai.agent.name")
    expect(again!.attributes["fl0.cost.usd"]).toBe(0.5)
    expect(again!.status).toEqual({ code: SpanStatusCode.ERROR, message: "agent stopped: error_max_turns" })
    expect(again!.attributes["error.type"]).toBe("agent:error_max_turns")
  })

  it("adds each edge taken as an event with its traversal number", async () => {
    scripted("r1")
    await flush()
    const [run] = named("fl0.run smoke")

    expect(run!.events.map(e => [e.name, e.attributes?.["fl0.edge.id"], e.attributes?.["fl0.edge.traversal"]])).toEqual([
      ["fl0.edge.taken", "s-t", 1],
      ["fl0.edge.taken", "t-c", 1],
      ["fl0.edge.taken", "c-t", 1],
    ])
  })

  it("replays events appended before tracing began", async () => {
    log.append({ kind: "run.started", runId: "r2", flowId: "smoke", flowVersion: 3, trigger: {} })
    log.append({ kind: "node.started", runId: "r2", nodeId: "check" })
    tracer.trace(log, "r2", flow)
    log.append({ kind: "node.finished", runId: "r2", nodeId: "check", output: {}, costUsd: 0 })
    log.append({ kind: "run.finished", runId: "r2", status: "succeeded" })
    await flush()

    expect(spans().map(s => s.name)).toEqual(["fl0.node check", "fl0.run smoke"])
  })

  it("gives each retried attempt its own span", async () => {
    log.append({ kind: "run.started", runId: "r3", flowId: "smoke", flowVersion: 3, trigger: {} })
    tracer.trace(log, "r3", flow)
    log.append({ kind: "node.started", runId: "r3", nodeId: "think" })
    log.append({ kind: "node.retrying", runId: "r3", nodeId: "think", attempt: 1, cause: "agent", delaySec: 0, reason: "flaked", costUsd: 0.1 })
    log.append({ kind: "node.started", runId: "r3", nodeId: "think" })
    log.append({ kind: "node.finished", runId: "r3", nodeId: "think", output: {}, costUsd: 0.2 })
    log.append({ kind: "run.finished", runId: "r3", status: "succeeded" })
    await flush()

    const attempts = named("invoke_agent think")
    expect(attempts.map(s => [s.attributes["fl0.cost.usd"], s.status.code])).toEqual([
      [0.1, SpanStatusCode.ERROR],
      [0.2, SpanStatusCode.UNSET],
    ])
  })

  it("makes the node's span active inside its scope", async () => {
    log.append({ kind: "run.started", runId: "r4", flowId: "smoke", flowVersion: 3, trigger: {} })
    tracer.trace(log, "r4", flow)
    log.append({ kind: "node.started", runId: "r4", nodeId: "think" })

    const active = tracer.scopeFor("r4", "think")(() => trace.getActiveSpan()?.spanContext().spanId)
    log.append({ kind: "node.finished", runId: "r4", nodeId: "think", output: {}, costUsd: 0 })
    log.append({ kind: "run.finished", runId: "r4", status: "succeeded" })
    await flush()

    expect(active).toBe(named("invoke_agent think")[0]!.spanContext().spanId)
    expect(tracer.scopeFor("r4", "think")(() => "untraced")).toBe("untraced")
  })

  it("ends every open span when the run parks waiting for a human", async () => {
    log.append({ kind: "run.started", runId: "r5", flowId: "smoke", flowVersion: 3, trigger: {} })
    tracer.trace(log, "r5", flow)
    log.append({ kind: "node.started", runId: "r5", nodeId: "check" })
    log.append({ kind: "node.waiting", runId: "r5", nodeId: "check", until: new Date().toISOString() })
    log.append({ kind: "run.waiting", runId: "r5", nodeIds: ["check"] })
    await flush()

    expect(spans().map(s => s.name)).toEqual(["fl0.node check", "fl0.run smoke"])
    expect(named("fl0.node check")[0]!.attributes).toMatchObject({ "fl0.cost.usd": 0, "fl0.node.waiting": true })
    expect(named("fl0.run smoke")[0]!.attributes["fl0.run.waiting"]).toBe(true)
  })

  it("closes a node still running when the run ends with no cost and an error", async () => {
    log.append({ kind: "run.started", runId: "r6", flowId: "smoke", flowVersion: 3, trigger: {} })
    tracer.trace(log, "r6", flow)
    log.append({ kind: "node.started", runId: "r6", nodeId: "think" })
    log.append({ kind: "run.finished", runId: "r6", status: "stopped", reason: "stopped" })
    await flush()

    const [think] = named("invoke_agent think")
    expect(think!.attributes["fl0.cost.usd"]).toBe(0)
    expect(think!.status.code).toBe(SpanStatusCode.ERROR)
  })

  it("gives a Run resumed after waiting a new run span linked to the first", async () => {
    log.append({ kind: "run.started", runId: "r7", flowId: "smoke", flowVersion: 3, trigger: {} })
    tracer.trace(log, "r7", flow)
    log.append({ kind: "node.started", runId: "r7", nodeId: "check" })
    log.append({ kind: "node.waiting", runId: "r7", nodeId: "check", until: new Date().toISOString() })
    log.append({ kind: "run.waiting", runId: "r7", nodeIds: ["check"] })
    log.append({ kind: "node.answered", runId: "r7", nodeId: "check", answer: "yes" })
    log.append({ kind: "node.finished", runId: "r7", nodeId: "check", output: { answer: "yes" }, costUsd: 0 })
    log.append({ kind: "edge.taken", runId: "r7", edgeId: "c-t", traversal: 1 })
    log.append({ kind: "node.started", runId: "r7", nodeId: "think" })
    log.append({ kind: "node.finished", runId: "r7", nodeId: "think", output: {}, costUsd: 0.1 })
    log.append({ kind: "run.finished", runId: "r7", status: "succeeded" })
    await flush()

    const [first, resumed] = named("fl0.run smoke")
    expect(resumed!.attributes).toMatchObject({ "fl0.run.id": "r7", "fl0.run.resumed": true, "fl0.flow.id": "smoke" })
    expect(resumed!.links.map(l => l.context.spanId)).toEqual([first!.spanContext().spanId])
    expect(parentOf(named("invoke_agent think")[0]!)).toBe(resumed!.spanContext().spanId)
    expect(resumed!.events.map(e => e.attributes?.["fl0.edge.id"])).toEqual(["c-t"])
  })

  it("follows a Run another process left waiting without replaying what it did", async () => {
    log.append({ kind: "run.started", runId: "r8", flowId: "smoke", flowVersion: 3, trigger: {} })
    log.append({ kind: "node.started", runId: "r8", nodeId: "check" })
    log.append({ kind: "node.waiting", runId: "r8", nodeId: "check", until: new Date().toISOString() })
    log.append({ kind: "run.waiting", runId: "r8", nodeIds: ["check"] })
    tracer.follow(log, "r8", flow)
    log.append({ kind: "node.answered", runId: "r8", nodeId: "check", answer: "yes" })
    log.append({ kind: "node.started", runId: "r8", nodeId: "think" })
    log.append({ kind: "node.finished", runId: "r8", nodeId: "think", output: {}, costUsd: 0.1 })
    log.append({ kind: "run.finished", runId: "r8", status: "succeeded" })
    await flush()

    expect(spans().map(s => s.name)).toEqual(["invoke_agent think", "fl0.run smoke"])
    expect(named("fl0.run smoke")[0]!.attributes).toMatchObject({ "fl0.run.id": "r8", "fl0.run.resumed": true, "fl0.flow.id": "smoke", "fl0.flow.version": 3 })
  })
})
