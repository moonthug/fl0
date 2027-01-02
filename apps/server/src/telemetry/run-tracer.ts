import { context, type Link, type Span, SpanKind, SpanStatusCode, trace, type Attributes, type Tracer } from "@opentelemetry/api"
import type { EventLog, NodeScope, RunEvent } from "@fl0/engine"
import type { Flow } from "@fl0/graph"
import { ATTR, EVENT, INVOKE_AGENT, SPAN } from "./attributes.ts"

type Traced = { runId: string; flow: Flow; base: Attributes; run?: Span; last?: Span; nodes: Map<string, Span>; unsubscribe?: () => void; done?: boolean }

// Turns one Run's events into a trace: a span for the Run, and under it one span per node execution.
export class RunTracer {
  private readonly runs = new Map<string, Traced>()

  constructor(private readonly tracer: Tracer) {}

  // Replays what the Run has logged so far, then follows it until it finishes.
  trace(log: EventLog, runId: string, flow: Flow): void {
    const traced = this.track(runId, flow)
    for (const event of log.read(runId)) this.on(traced, event)
    if (!traced.done) traced.unsubscribe = log.subscribe(runId, event => this.on(traced, event))
  }

  // Follows a Run another process started and left waiting: what it did then is in that process's trace, so only what happens from now on is traced.
  // Says whether it began following, so only the caller that began can forget the Run.
  follow(log: EventLog, runId: string, flow: Flow): boolean {
    if (this.runs.has(runId)) return false
    const traced = this.track(runId, flow)
    traced.unsubscribe = log.subscribe(runId, event => this.on(traced, event))

    return true
  }

  // Stops following a Run that won't go on after all, such as one whose retry was refused.
  forget(runId: string): void {
    this.runs.get(runId)?.unsubscribe?.()
    this.runs.delete(runId)
  }

  // Runs fn with the node's open span active, so work it starts, such as Claude Code, joins the Run's trace.
  scopeFor(runId: string, nodeId: string): NodeScope {
    const span = this.runs.get(runId)?.nodes.get(nodeId)

    return fn => (span ? context.with(trace.setSpan(context.active(), span), fn) : fn())
  }

  private track(runId: string, flow: Flow): Traced {
    const traced: Traced = { runId, flow, nodes: new Map(), base: { [ATTR.runId]: runId, [ATTR.flowId]: flow.id, [ATTR.flowVersion]: flow.version } }
    this.runs.set(runId, traced)

    return traced
  }

  private on(traced: Traced, event: RunEvent) {
    if (event.kind === "run.started") {
      traced.base = { ...traced.base, [ATTR.flowId]: event.flowId, [ATTR.flowVersion]: event.flowVersion }
      traced.run = this.tracer.startSpan(SPAN.run(event.flowId), { kind: SpanKind.INTERNAL, attributes: traced.base }, context.active())
      return
    }
    // The first event after the Run waited opens a new run span, linked to the one that ended when it parked.
    if (!traced.run) this.resume(traced)

    switch (event.kind) {
      case "node.started":
        return this.startNode(traced, event.nodeId)
      case "node.finished":
        return this.endNode(traced, event.nodeId, event.costUsd)
      case "node.failed":
        return this.endNode(traced, event.nodeId, event.costUsd ?? 0, { reason: event.reason, cause: event.cause })
      case "node.retrying": {
        traced.nodes.get(event.nodeId)?.addEvent(EVENT.retrying, { [ATTR.attempt]: event.attempt, [ATTR.errorType]: event.cause })
        return this.endNode(traced, event.nodeId, event.costUsd ?? 0, { reason: event.reason, cause: event.cause })
      }
      case "node.waiting": {
        traced.nodes.get(event.nodeId)?.setAttribute(ATTR.nodeWaiting, true)
        return this.endNode(traced, event.nodeId, 0)
      }
      case "edge.taken":
        traced.run?.addEvent(EVENT.edgeTaken, { [ATTR.edgeId]: event.edgeId, [ATTR.edgeTraversal]: event.traversal })
        return
      case "run.waiting":
        // Waiting for a time it stays in this process, so its spans go on, a parent's subflow Node's with them.
        if (event.until) return
        traced.run?.setAttribute(ATTR.runWaiting, true)
        return this.endRun(traced, "the run parked waiting")
      case "run.finished":
        traced.run?.setAttribute(ATTR.runStatus, event.status)
        if (event.status !== "succeeded") traced.run?.setStatus({ code: SpanStatusCode.ERROR, message: event.reason ?? event.status })
        this.endRun(traced, `the run ended: ${event.reason ?? event.status}`)
        traced.done = true
        traced.unsubscribe?.()
        this.runs.delete(traced.runId)
        return
    }
  }

  private resume(traced: Traced) {
    const links: Link[] = traced.last ? [{ context: traced.last.spanContext() }] : []
    traced.run = this.tracer.startSpan(SPAN.run(traced.flow.id), { kind: SpanKind.INTERNAL, attributes: { ...traced.base, [ATTR.runResumed]: true }, links }, context.active())
  }

  private startNode(traced: Traced, nodeId: string) {
    const node = traced.flow.nodes.find(n => n.id === nodeId)
    const type = node?.type ?? "unknown"
    const attributes: Attributes = { ...traced.base, [ATTR.nodeId]: nodeId, [ATTR.nodeType]: type }
    if (node?.type === "agent") {
      attributes[ATTR.genAiOperation] = INVOKE_AGENT
      attributes[ATTR.genAiAgentName] = nodeId
      // A node that names no model gets the one Claude Code reports, set by tracedQuery.
      if (node.model) attributes[ATTR.genAiRequestModel] = node.model
    }
    const parent = traced.run ? trace.setSpan(context.active(), traced.run) : context.active()
    const name = node?.type === "agent" ? SPAN.agent(nodeId) : SPAN.node(nodeId)

    this.endNode(traced, nodeId, 0, { reason: "the node started again before it ended" })
    traced.nodes.set(nodeId, this.tracer.startSpan(name, { kind: SpanKind.INTERNAL, attributes }, parent))
  }

  private endNode(traced: Traced, nodeId: string, costUsd: number, failure?: { reason: string; cause?: string }) {
    const span = traced.nodes.get(nodeId)
    if (!span) return

    span.setAttribute(ATTR.costUsd, costUsd)
    if (failure) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: failure.reason })
      if (failure.cause) span.setAttribute(ATTR.errorType, failure.cause)
    }
    span.end()
    traced.nodes.delete(nodeId)
  }

  // Nodes still open when the run span ends never reported a cost, so they end with none and an error.
  private endRun(traced: Traced, reason: string) {
    for (const nodeId of [...traced.nodes.keys()]) this.endNode(traced, nodeId, 0, { reason })
    traced.run?.end()
    traced.last = traced.run
    traced.run = undefined
  }
}
