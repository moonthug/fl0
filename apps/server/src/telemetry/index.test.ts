import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { context, propagation, trace } from "@opentelemetry/api"
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks"
import { W3CTraceContextPropagator } from "@opentelemetry/core"
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import { AgentExecutor, MemoryEventLog, SharedFolder, SkillLibrary, basicExecutors, draftCommitQuery, type Executor } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"
import { RunTracer, startTelemetry, tracedEngine, tracedQuery } from "./index.ts"

describe("startTelemetry", () => {
  it("stays off unless an OTLP endpoint is set", () => {
    expect(startTelemetry({ PATH: "/bin" })).toBeUndefined()
  })
})

describe("tracedQuery", () => {
  it("turns on Claude Code's own tracing and keeps the rest of the env and options", async () => {
    const seen: (Options | undefined)[] = []
    const inner = async function* (params: { prompt: unknown; options?: Options }) {
      seen.push(params.options)
      yield { type: "result" } as SDKMessage
    }
    const query = tracedQuery(inner, { PATH: "/bin", OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318" })

    for await (const _ of query({ prompt: "Go", options: { model: "sonnet" } })) void _

    expect(seen[0]).toMatchObject({ model: "sonnet" })
    expect(seen[0]?.env).toEqual({
      PATH: "/bin",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
      CLAUDE_CODE_ENABLE_TELEMETRY: "1",
      CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: "1",
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
    })
  })

  it("passes the active span to Claude Code as TRACEPARENT", async () => {
    const contextManager = new AsyncLocalStorageContextManager().enable()
    context.setGlobalContextManager(contextManager)
    propagation.setGlobalPropagator(new W3CTraceContextPropagator())
    const seen: (Options | undefined)[] = []
    const inner = async function* (params: { prompt: unknown; options?: Options }) {
      seen.push(params.options)
      yield { type: "result" } as SDKMessage
    }
    const span = new TracerProvider().getTracer("test").startSpan("node")

    try {
      const query = context.with(trace.setSpan(context.active(), span), () => tracedQuery(inner, {})({ prompt: "Go" }))
      for await (const _ of query) void _
      for await (const _ of tracedQuery(inner, {})({ prompt: "Go" })) void _
    } finally {
      span.end()
      contextManager.disable()
      context.disable()
      propagation.disable()
    }

    const { traceId, spanId } = span.spanContext()
    expect(seen[0]?.env?.TRACEPARENT).toBe(`00-${traceId}-${spanId}-01`)
    expect(seen[1]?.env).not.toHaveProperty("TRACEPARENT")
  })

  it("keeps the node's TRACEPARENT under draftCommitQuery, even when fl0 inherited another", async () => {
    const contextManager = new AsyncLocalStorageContextManager().enable()
    context.setGlobalContextManager(contextManager)
    propagation.setGlobalPropagator(new W3CTraceContextPropagator())
    const inherited = "00-11111111111111111111111111111111-2222222222222222-01"
    const saved = process.env.TRACEPARENT
    process.env.TRACEPARENT = inherited
    const seen: (Options | undefined)[] = []
    const inner = async function* (params: { prompt: unknown; options?: Options }) {
      seen.push(params.options)
      yield { type: "result" } as SDKMessage
    }
    const span = new TracerProvider().getTracer("test").startSpan("node")

    try {
      const query = context.with(trace.setSpan(context.active(), span), () => draftCommitQuery(tracedQuery(inner))({ prompt: "Go" }))
      for await (const _ of query) void _
    } finally {
      span.end()
      contextManager.disable()
      context.disable()
      propagation.disable()
      if (saved === undefined) delete process.env.TRACEPARENT
      else process.env.TRACEPARENT = saved
    }

    const { traceId, spanId } = span.spanContext()
    const env = seen[0]?.env as Record<string, string | undefined>
    expect(env.TRACEPARENT).toBe(`00-${traceId}-${spanId}-01`)
    expect(env.TRACEPARENT).not.toBe(inherited)
    const pairs = Object.fromEntries(Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`], env[`GIT_CONFIG_VALUE_${i}`]]))
    expect(pairs).toMatchObject({ "commit.gpgsign": "false", "tag.gpgsign": "false" })
  })

  it("leaves an exporter or protocol the user chose", async () => {
    const seen: (Options | undefined)[] = []
    const inner = async function* (params: { prompt: unknown; options?: Options }) {
      seen.push(params.options)
      yield { type: "result" } as SDKMessage
    }
    const query = tracedQuery(inner, { OTEL_TRACES_EXPORTER: "console", OTEL_EXPORTER_OTLP_PROTOCOL: "grpc" })

    for await (const _ of query({ prompt: "Go" })) void _

    expect(seen[0]?.env).toMatchObject({ OTEL_TRACES_EXPORTER: "console", OTEL_EXPORTER_OTLP_PROTOCOL: "grpc" })
  })
})

describe("tracedEngine", () => {
  it("traces each Run it starts and runs every executor inside its node's span", async () => {
    const contextManager = new AsyncLocalStorageContextManager().enable()
    context.setGlobalContextManager(contextManager)
    const exporter = new InMemorySpanExporter()
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
    const log = new MemoryEventLog()
    let active: string | undefined
    const probe: Executor<"script"> = {
      run: async () => {
        await Promise.resolve()
        active = trace.getActiveSpan()?.spanContext().spanId

        return { kind: "finished", output: {}, costUsd: 0.1 }
      },
    }
    const flow = Flow.parse({
      id: "probe",
      name: "Probe",
      version: 1,
      policy: { budgetUsd: 1 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
        { id: "work", type: "script", label: "Work", cmd: ["true"], x: 0, y: 0 },
      ],
      edges: [{ id: "s-w", from: { node: "start", port: "out" }, to: { node: "work", port: "in" } }],
    })
    const engine = tracedEngine(
      { log, executors: { ...basicExecutors, script: probe }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-otel-"))) },
      new RunTracer(provider.getTracer("test")),
    )

    try {
      const runId = engine.start(flow, {})
      expect((await engine.run(runId)).status).toBe("succeeded")
      await provider.forceFlush()
    } finally {
      contextManager.disable()
      context.disable()
    }

    const spans = exporter.getFinishedSpans()
    expect(spans.map(s => s.name)).toEqual(["fl0.node start", "fl0.node work", "fl0.run probe"])
    const work = spans[1]
    expect(work!.attributes["fl0.cost.usd"]).toBe(0.1)
    expect(active).toBe(work!.spanContext().spanId)
  })
})

// Sets up what startTelemetry would, against an in-memory exporter, for the length of fn.
async function withTracing(fn: (provider: TracerProvider, exporter: InMemorySpanExporter) => Promise<void>) {
  const contextManager = new AsyncLocalStorageContextManager().enable()
  context.setGlobalContextManager(contextManager)
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  const exporter = new InMemorySpanExporter()
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] })
  try {
    await fn(provider, exporter)
    await provider.forceFlush()
  } finally {
    contextManager.disable()
    context.disable()
    propagation.disable()
  }
}

const TELEMETRY_STARTED = "2026-12-10T18:03:00.102Z [DEBUG] [3P telemetry] Created 0 log exporter(s)\n"

describe("tracedQuery holds the prompt for Claude Code's telemetry", () => {
  it("sends the prompt once Claude Code says its telemetry started, and ends the input after the result", async () => {
    const events: string[] = []
    let options: Options | undefined
    const inner = async function* (params: { prompt: unknown; options?: Options }) {
      options = params.options
      const input = (params.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]()
      let sent = false
      const first = input.next().then(m => ((sent = true), m))
      await new Promise(r => setTimeout(r, 20))
      events.push(`sent before telemetry: ${sent}`)
      params.options?.stderr?.(TELEMETRY_STARTED)
      events.push(`prompt: ${((await first).value as SDKUserMessage).message.content}`)
      yield { type: "result" } as SDKMessage
      events.push(`input ended: ${(await input.next()).done}`)
    }

    for await (const _ of tracedQuery(inner, {})({ prompt: "Go" })) void _

    expect(events).toEqual(["sent before telemetry: false", "prompt: Go", "input ended: true"])
    expect(options?.extraArgs).toMatchObject({ "debug-to-stderr": null })
  })

  it("sends the prompt anyway when Claude Code never says", async () => {
    let prompt: unknown
    const inner = async function* (params: { prompt: unknown; options?: Options }) {
      prompt = (await (params.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]().next()).value?.message.content
      yield { type: "result" } as SDKMessage
    }

    for await (const _ of tracedQuery(inner, {}, { readyTimeoutMs: 10 })({ prompt: "Go" })) void _

    expect(prompt).toBe("Go")
  })
})

describe("tracedQuery and the model", () => {
  const inner = async function* (params: { prompt: unknown; options?: Options }) {
    params.options?.stderr?.(TELEMETRY_STARTED)
    yield { type: "system", subtype: "init", model: "claude-haiku-9" } as SDKMessage
    yield { type: "result" } as SDKMessage
  }

  it("records the model Claude Code reports when the node names none", async () => {
    await withTracing(async (provider, exporter) => {
      const span = provider.getTracer("t").startSpan("invoke_agent think")
      const query = context.with(trace.setSpan(context.active(), span), () => tracedQuery(inner, {})({ prompt: "Go" }))
      for await (const _ of query) void _
      span.end()
      await provider.forceFlush()

      expect(exporter.getFinishedSpans()[0]!.attributes["gen_ai.request.model"]).toBe("claude-haiku-9")
    })
  })

  it("keeps the model the node names", async () => {
    await withTracing(async (provider, exporter) => {
      const span = provider.getTracer("t").startSpan("invoke_agent think", { attributes: { "gen_ai.request.model": "haiku" } })
      const query = context.with(trace.setSpan(context.active(), span), () => tracedQuery(inner, {})({ prompt: "Go", options: { model: "haiku" } }))
      for await (const _ of query) void _
      span.end()
      await provider.forceFlush()

      expect(exporter.getFinishedSpans()[0]!.attributes["gen_ai.request.model"]).toBe("haiku")
    })
  })
})

describe("tracedEngine with the agent executor", () => {
  it("hands Claude Code the agent node's own span as TRACEPARENT", async () => {
    let traceparent: string | undefined
    const inner = async function* (params: { prompt: unknown; options?: Options }) {
      traceparent = params.options?.env?.TRACEPARENT
      params.options?.stderr?.(TELEMETRY_STARTED)
      await (params.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]().next()
      yield { type: "system", subtype: "init", skills: [], model: "claude-haiku-9" } as unknown as SDKMessage
      yield { type: "result", subtype: "success", session_id: "s1", total_cost_usd: 0.02, structured_output: { word: "heron" } } as unknown as SDKMessage
    }
    const root = mkdtempSync(join(tmpdir(), "fl0-otel-agent-"))
    const skills = join(root, "skills-lib")
    mkdirSync(join(skills, ".claude-plugin"), { recursive: true })
    writeFileSync(join(skills, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "fl0" }))
    const flow = Flow.parse({
      id: "probe",
      name: "Probe",
      version: 1,
      policy: { budgetUsd: 1 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
        { id: "think", type: "agent", label: "Think", prompt: "Go", output: { type: "object" }, x: 0, y: 0 },
      ],
      edges: [{ id: "s-t", from: { node: "start", port: "out" }, to: { node: "think", port: "in" } }],
    })

    await withTracing(async (provider, exporter) => {
      const agent = new AgentExecutor({ library: new SkillLibrary(skills), query: tracedQuery(inner, {}) })
      const engine = tracedEngine({ log: new MemoryEventLog(), executors: { ...basicExecutors, agent }, workspaces: new SharedFolder(root) }, new RunTracer(provider.getTracer("t")))
      const runId = engine.start(flow, {})
      expect((await engine.run(runId)).status).toBe("succeeded")
      await provider.forceFlush()

      const think = exporter.getFinishedSpans().find(s => s.name === "invoke_agent think")!
      expect(traceparent).toBe(`00-${think.spanContext().traceId}-${think.spanContext().spanId}-01`)
      expect(think.attributes).toMatchObject({ "fl0.cost.usd": 0.02, "gen_ai.request.model": "claude-haiku-9" })
    })
  })

  it("follows a Run it adopts after another process left it waiting", async () => {
    const log = new MemoryEventLog()
    const flow = Flow.parse({ id: "probe", name: "Probe", version: 1, policy: { budgetUsd: 1 }, nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 }], edges: [] })
    log.append({ kind: "run.started", runId: "r1", flowId: "probe", flowVersion: 1, trigger: {} })
    log.append({ kind: "run.waiting", runId: "r1", nodeIds: [] })

    await withTracing(async (provider, exporter) => {
      const engine = tracedEngine({ log, executors: basicExecutors, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-otel-"))) }, new RunTracer(provider.getTracer("t")))
      engine.adopt(flow, "r1")
      log.append({ kind: "run.finished", runId: "r1", status: "succeeded" })
      await provider.forceFlush()

      expect(exporter.getFinishedSpans().map(s => [s.name, s.attributes["fl0.run.resumed"]])).toEqual([["fl0.run probe", true]])
    })
  })

  it("keeps tracing a Run it retries after the Run ended on this engine", async () => {
    let failB = true
    const script: Executor<"script"> = {
      run: async node => (node.id === "b" && failB ? { kind: "failed", reason: "boom", cause: "error" } : { kind: "finished", output: {}, costUsd: 0 }),
    }
    const flow = Flow.parse({
      id: "abc",
      name: "ABC",
      version: 1,
      policy: { budgetUsd: 1 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
        { id: "a", type: "script", label: "A", cmd: ["true"], x: 0, y: 0 },
        { id: "b", type: "script", label: "B", cmd: ["true"], x: 0, y: 0 },
        { id: "c", type: "script", label: "C", cmd: ["true"], x: 0, y: 0 },
      ],
      edges: [{ id: "s-a", from: { node: "start", port: "out" }, to: { node: "a", port: "in" } }, { id: "a-b", from: { node: "a", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } }],
    })

    await withTracing(async (provider, exporter) => {
      const engine = tracedEngine({ log: new MemoryEventLog(), executors: { ...basicExecutors, script }, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-otel-"))) }, new RunTracer(provider.getTracer("t")))
      const runId = engine.start(flow, {})
      expect((await engine.run(runId)).status).toBe("failed")
      exporter.reset()

      failB = false
      const retried = await engine.retry(runId, { by: "test" })
      if (retried.kind !== "retrying") throw new Error(retried.reason)
      expect((await retried.done).status).toBe("succeeded")
      await provider.forceFlush()

      const spans = exporter.getFinishedSpans()
      expect(spans.map(s => s.name)).toEqual(["fl0.node b", "fl0.node c", "fl0.run abc"])
      expect(spans[2]!.attributes["fl0.run.status"]).toBe("succeeded")
    })
  })

  it("keeps tracing a Run when a second retry, arriving while the first reopens its workspace, is refused", async () => {
    let failB = true
    const script: Executor<"script"> = {
      run: async node => (node.id === "b" && failB ? { kind: "failed", reason: "boom", cause: "error" } : { kind: "finished", output: {}, costUsd: 0 }),
    }
    // The workspace is removed when the Run ends, so a retry has to open it again, which takes a moment.
    const workspaces = {
      open: async () => (await new Promise(resolve => setTimeout(resolve, 20)), { type: "shared" as const, path: mkdtempSync(join(tmpdir(), "fl0-otel-")) }),
      close: async () => ({ removed: true }),
    }
    const flow = Flow.parse({
      id: "abc", name: "ABC", version: 1, policy: { budgetUsd: 1 },
      nodes: [
        { id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 },
        { id: "b", type: "script", label: "B", cmd: ["true"], x: 0, y: 0 },
        { id: "c", type: "script", label: "C", cmd: ["true"], x: 0, y: 0 },
      ],
      edges: [{ id: "s-b", from: { node: "start", port: "out" }, to: { node: "b", port: "in" } }, { id: "b-c", from: { node: "b", port: "out" }, to: { node: "c", port: "in" } }],
    })

    await withTracing(async (provider, exporter) => {
      const engine = tracedEngine({ log: new MemoryEventLog(), executors: { ...basicExecutors, script }, workspaces }, new RunTracer(provider.getTracer("t")))
      const runId = engine.start(flow, {})
      expect((await engine.run(runId)).status).toBe("failed")
      exporter.reset()

      failB = false
      const both = await Promise.all([engine.retry(runId, { by: "alex" }), engine.retry(runId, { by: "sam" })])
      expect(both.map(r => r.kind).sort()).toEqual(["refused", "retrying"])
      const going = both.find(r => r.kind === "retrying")
      if (going?.kind !== "retrying") throw new Error("no retry went ahead")
      expect((await going.done).status).toBe("succeeded")
      await provider.forceFlush()

      expect(exporter.getFinishedSpans().map(s => s.name)).toEqual(["fl0.node b", "fl0.node c", "fl0.run abc"])
    })
  })

  it("stops following a Run whose retry is refused", async () => {
    const flow = Flow.parse({ id: "probe", name: "Probe", version: 1, policy: { budgetUsd: 1 }, nodes: [{ id: "start", type: "trigger", label: "Start", source: "manual", x: 0, y: 0 }], edges: [] })

    await withTracing(async (provider, exporter) => {
      const log = new MemoryEventLog()
      const engine = tracedEngine({ log, executors: basicExecutors, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-otel-"))) }, new RunTracer(provider.getTracer("t")))
      const runId = engine.start(flow, {})
      expect((await engine.run(runId)).status).toBe("succeeded")
      exporter.reset()

      expect((await engine.retry(runId, { by: "test" })).kind).toBe("refused")
      log.append({ kind: "node.started", runId, nodeId: "start" })
      await provider.forceFlush()

      expect(exporter.getFinishedSpans()).toEqual([])
    })
  })
})
