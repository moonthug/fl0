import { context, propagation, trace } from "@opentelemetry/api"
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks"
import { W3CTraceContextPropagator } from "@opentelemetry/core"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import { resourceFromAttributes } from "@opentelemetry/resources"
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace"
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions"
import type { Options, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import { Engine, type EngineOptions, type QueryFn, type Retried, type RetryRequest, type RunParent } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import { ATTR } from "./attributes.ts"
import { RunTracer } from "./run-tracer.ts"

export { RunTracer } from "./run-tracer.ts"

export type Telemetry = { tracer: RunTracer; shutdown(): Promise<void> }

// Off unless the standard OTLP endpoint variables are set, so fl0 behaves as before without them.
export function startTelemetry(env: NodeJS.ProcessEnv = process.env): Telemetry | undefined {
  if (!env.OTEL_EXPORTER_OTLP_ENDPOINT && !env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) return undefined

  // The exporter reads the endpoint, headers and timeouts from the same OTEL_* variables.
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME ?? "fl0" }),
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
  })
  const contextManager = new AsyncLocalStorageContextManager().enable()
  context.setGlobalContextManager(contextManager)
  propagation.setGlobalPropagator(new W3CTraceContextPropagator())
  trace.setGlobalTracerProvider(provider)

  return {
    tracer: new RunTracer(provider.getTracer("fl0")),
    shutdown: () => provider.shutdown(),
  }
}

export type SdkQuery = (params: { prompt: string | AsyncIterable<SDKUserMessage>; options?: Options }) => AsyncIterable<SDKMessage>

// The debug line Claude Code logs once its telemetry is up; it starts seconds into start-up, and an interaction begun before then gets no span.
const TELEMETRY_STARTED = /\[3P telemetry\] (Created \d+ log exporter|Exporters that may carry)/
// Waits this long for that line, and a moment after it for the tracer that follows the log exporters.
const READY_TIMEOUT_MS = 8_000
const READY_GRACE_MS = 250

// Has Claude Code export its own spans to the same collector, under the node's span; prompt and tool content stay redacted, the SDK default.
export function tracedQuery(inner: SdkQuery, env: NodeJS.ProcessEnv = process.env, { readyTimeoutMs = READY_TIMEOUT_MS } = {}): QueryFn {
  const traced = {
    ...env,
    CLAUDE_CODE_ENABLE_TELEMETRY: "1",
    CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: "1",
    OTEL_TRACES_EXPORTER: env.OTEL_TRACES_EXPORTER ?? "otlp",
    OTEL_EXPORTER_OTLP_PROTOCOL: env.OTEL_EXPORTER_OTLP_PROTOCOL ?? "http/protobuf",
  }

  return params => {
    // The node's span, active here, becomes the parent of Claude Code's interaction span; set explicitly rather than trusting the SDK's beta injection.
    const span = trace.getActiveSpan()
    const carrier: Record<string, string> = {}
    propagation.inject(context.active(), carrier)
    const parent = carrier.traceparent ? { TRACEPARENT: carrier.traceparent, ...(carrier.tracestate && { TRACESTATE: carrier.tracestate }) } : {}

    const ready = signal()
    const ended = signal()
    const timer = setTimeout(ready.fire, readyTimeoutMs)
    let seen = ""
    const stderr = (data: string) => {
      seen = (seen + data).slice(-400)
      if (TELEMETRY_STARTED.test(seen)) setTimeout(ready.fire, READY_GRACE_MS)
      params.options?.stderr?.(data)
    }
    // The prompt goes in as streaming input, so it can wait for telemetry; the input ends with the result, as a string prompt's would.
    async function* prompt(): AsyncGenerator<SDKUserMessage> {
      await ready.fired
      clearTimeout(timer)
      yield { type: "user", message: { role: "user", content: params.prompt }, parent_tool_use_id: null, session_id: "" }
      await ended.fired
    }
    const options: Options = {
      ...params.options,
      env: { ...traced, ...parent, ...params.options?.env },
      extraArgs: { ...params.options?.extraArgs, "debug-to-stderr": null },
      stderr,
    }

    return watched(inner({ prompt: prompt(), options }), message => {
      if (message.type === "system" && message.subtype === "init" && !params.options?.model) span?.setAttribute(ATTR.genAiRequestModel, message.model)
      if (message.type === "result") ended.fire()
    }, () => {
      clearTimeout(timer)
      ready.fire()
      ended.fire()
    })
  }
}

function signal() {
  let fire!: () => void
  const fired = new Promise<void>(resolve => (fire = resolve))

  return { fired, fire: () => fire() }
}

async function* watched(messages: AsyncIterable<SDKMessage>, each: (message: SDKMessage) => void, done: () => void): AsyncGenerator<SDKMessage> {
  try {
    for await (const message of messages) {
      each(message)
      yield message
    }
  } finally {
    done()
  }
}

// An engine whose every Run is traced from its first event, and whose executors run inside their node's span.
export function tracedEngine(options: EngineOptions, tracer: RunTracer): Engine {
  return new TracedEngine({ ...options, nodeScope: (runId, nodeId) => tracer.scopeFor(runId, nodeId) }, tracer)
}

class TracedEngine extends Engine {
  constructor(
    private readonly traced: EngineOptions,
    private readonly tracer: RunTracer,
  ) {
    super(traced)
  }

  override start(flow: Flow, trigger: unknown, parent?: RunParent, flowHash?: string, whileOff?: boolean): string {
    const runId = super.start(flow, trigger, parent, flowHash, whileOff)
    this.tracer.trace(this.traced.log, runId, flow)

    return runId
  }

  // A Run another process left waiting is traced from here on, when this engine answers or times it out.
  override adopt(flow: Flow, runId: string) {
    super.adopt(flow, runId)
    this.tracer.follow(this.traced.log, runId, flow)
  }

  // The tracer let go of the Run at its run.finished; follow it again before run.retried is logged, so the first Node run again gets its span.
  override async retry(runId: string, request: RetryRequest, signal?: AbortSignal): Promise<Retried> {
    // A retry refused beside one that went ahead leaves the tracing to it: only the call that began following forgets.
    const began = this.retryable(runId, request).ok && this.tracer.follow(this.traced.log, runId, this.flowOf(runId))
    const retried = await super.retry(runId, request, signal)
    if (began && retried.kind === "refused") this.tracer.forget(runId)

    return retried
  }
}
