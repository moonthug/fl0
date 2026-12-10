# Runs export as OpenTelemetry traces, behind one optional exporter

The event log says which node of a Run failed and what it cost, but not what an agent did inside the node. Teams already run OTLP backends (Honeycomb, Datadog, Jaeger), and Claude Code can export its own spans to them as children of a caller's span.

## Decision

- **Off unless asked for.** `apps/server` starts tracing only when `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` is set, and exports over OTLP/HTTP protobuf. With neither set, the engine is built exactly as before.
- **Spans come from the event log.** `RunTracer` reads a Run's backlog and then subscribes to it. `run.started` opens `fl0.run <flow>`. Each `node.started` opens a child span, which is closed by `node.finished`, `node.failed`, `node.retrying` (so each retry attempt gets its own span) or `node.waiting`. `edge.taken` is a span event on the Run span carrying its traversal number. A node span still open when its Run span ends is closed with cost 0 and an error status, so every node span carries a cost.
- **A Run that waits gets one run span per stretch of work.** `run.waiting` ends the Run span, but the tracer stays subscribed. The next event, an answer or a timeout, opens a new `fl0.run <flow>` span with `fl0.run.resumed=true`, linked to the one that ended. A Run the server adopts from another process is followed from that point on, without replaying what the other process did.
- **The engine knows nothing of OpenTelemetry.** It gains one option, `nodeScope(runId, nodeId)`, and runs every executor call inside the scope that option returns. The server's scope makes the node's span active (AsyncLocalStorage). `@fl0/graph` and `@fl0/engine` take no OTel dependency.
- **Claude Code joins the trace through `TRACEPARENT`.** The agent executor's `query` is wrapped (`tracedQuery`). The wrapper sets `CLAUDE_CODE_ENABLE_TELEMETRY=1`, `CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1`, `OTEL_TRACES_EXPORTER=otlp` and the OTLP protocol for the subprocess. It also injects the active node span as `TRACEPARENT` itself, because the SDK's bundled OTel API did not see fl0's context. Nothing turns on prompt or tool content logging, so both stay redacted.
- **The prompt waits for Claude Code's telemetry.** Claude Code starts its telemetry a few seconds into start-up, after the SDK's `init` message, and an interaction begun before then gets no span at all. With a string prompt, a short agent call was over before that, so it left no `claude_code.interaction` span. When tracing is on, `tracedQuery` therefore sends the prompt as streaming input. It runs Claude Code with `--debug-to-stderr`, sends the prompt once the debug log says telemetry has started (or after 8s), and ends the input with the result, as a string prompt would. This adds the start-up wait to each agent call, only when tracing is on.
- **Agent spans carry the model.** A node's own `model` is `gen_ai.request.model`. When the node names none, `tracedQuery` sets it from the model Claude Code reports in its `init` message.
- **One module pins the names.** `apps/server/src/telemetry/attributes.ts` holds every span name and attribute key: the GenAI agent conventions (`invoke_agent`, `gen_ai.operation.name`, `gen_ai.agent.name`, `gen_ai.request.model`) and fl0's own `fl0.*` keys, including `fl0.cost.usd`. The GenAI conventions are in Development status, so this is the one place to change when they move.

## Consequences

- Claude Code's span names come from its beta tracing. Observed with the SDK this repo pins: `claude_code.interaction`, with `claude_code.llm_request` and `claude_code.tool` (with `claude_code.tool.blocked_on_user` and `claude_code.tool.execution`) under it. Tests do not assert them.
- Waiting for telemetry relies on a debug log line, `[3P telemetry] Created N log exporter(s)` or `Exporters that may carry…`. It is pinned in `tracedQuery`. If Claude Code changes the wording, each agent call waits the full 8s and is still traced.
- Managed settings can own Claude Code's OTel configuration. When they claim `OTEL_EXPORTER_OTLP_HEADERS`, Claude Code drops the endpoint fl0 passes and exports where the managed settings say: to its default, `localhost:4318`, if they set none. Tracing still works with a local collector on that port, but fl0 cannot send Claude Code's spans elsewhere on such a machine.
- Traces are one more place to read a Run, not instead of the event log, which stays the source of truth. Showing traces in fl0's canvas is not part of this.

## Considered Options

- **Exporter inside the engine.** Rejected: the engine would take an OTel dependency, and the export is a concern of the process hosting the engine.
- **Scope on `RunContext`, applied by the agent executor.** Rejected for now: the agent executor is protected from Flow runs, and wrapping every executor call is simpler. It also lets any executor that spawns traced work join the trace.
- **Letting Claude Code export sooner or exit later** (a shorter `OTEL_TRACES_EXPORT_INTERVAL`, reading the stream to its end, holding input open after the result). Tried and rejected: the interaction span was missing because it began before Claude Code's tracer existed, not because it was lost at exit.
- **A fixed delay before the prompt.** Rejected: start-up time varies by machine, and the debug line says when telemetry is ready.
