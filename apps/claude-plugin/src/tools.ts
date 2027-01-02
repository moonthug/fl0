import { z } from "zod"
import { ApiError, type Client, type Run, type RunEvent } from "./client.ts"
import type { Project } from "./project.ts"

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }

export type Tool = {
  name: string
  description: string
  inputSchema: z.ZodRawShape
  // The MCP server has already checked the input against inputSchema.
  handler: (input: any) => Promise<ToolResult>
}

const RECENT_EVENTS = 10
const LATEST_RUNS = 10

// Fields too big to read back in a session: a Node's output, its log lines, the trigger and the workspace.
const BULKY = new Set(["runId", "output", "entry", "trigger", "skills", "workspace", "asks"])

// Kinds that end a Node's wait.
const SETTLES = new Set(["node.answered", "node.timed-out", "node.finished", "node.failed", "node.started"])

const text = (value: unknown): ToolResult => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] })

const failed = (error: unknown): ToolResult => {
  const message = error instanceof Error ? error.message : String(error)
  const issues = error instanceof ApiError ? (error.issues ?? []).map(i => `\n- ${i.path}: ${i.message}`) : []

  return { isError: true, content: [{ type: "text", text: message + issues.join("") }] }
}

// A handler never throws: the session reads the API's refusal as the tool's result.
const safely = <I>(run: (input: I) => Promise<unknown>) => (input: I): Promise<ToolResult> => run(input).then(text, failed)

const brief = (event: RunEvent) => Object.fromEntries(Object.entries(event).filter(([field]) => !BULKY.has(field)))

// What a person needs to follow a Run and answer it, in place of its whole event log.
export function followRun({ events, ...summary }: Run) {
  const waiting = new Map<string, Record<string, unknown>>()
  const failures: Record<string, unknown>[] = []
  let reason: unknown

  for (const e of events) {
    if (e.nodeId && SETTLES.has(e.kind)) waiting.delete(e.nodeId)
    if (e.kind === "node.waiting" && e.nodeId) waiting.set(e.nodeId, { nodeId: e.nodeId, question: e.question, ...(e.options ? { options: e.options } : {}), until: e.until })
    if (e.kind === "node.failed") failures.push({ nodeId: e.nodeId, reason: e.reason, ...(e.cause ? { cause: e.cause } : {}) })
    if (e.kind === "run.finished") {
      // A stopped Run leaves its waiting Nodes unanswered in the log, but nothing waits any more.
      waiting.clear()
      reason = e.reason
    }
    // Retried, the Run is going again: why it ended before no longer stands, and its old waits were set aside (ADR 0015).
    if (e.kind === "run.retried") {
      waiting.clear()
      reason = undefined
    }
  }

  return {
    ...summary,
    ...(reason ? { reason } : {}),
    waiting: [...waiting.values()],
    failures,
    recent: events.filter(e => e.kind !== "node.log").slice(-RECENT_EVENTS).map(brief),
  }
}

export function createTools(client: Client, project: Project): Tool[] {
  return [
    {
      name: "up",
      description: "Start fl0's server and canvas for this session's folder, creating its .fl0 folder if needed. Safe to call when it is already up. Returns the canvas's address.",
      inputSchema: {
        network: z.boolean().optional().describe("Open the canvas to other machines on the network, such as over a VPN; anyone who can reach it can start Runs. Leave out for this machine only"),
      },
      handler: safely(({ network }: { network?: boolean }) => project.up(network)),
    },
    {
      name: "down",
      description: "Stop the fl0 server and canvas of this session's folder, and any Run going on in them. Its Flows and past Runs are kept.",
      inputSchema: {},
      handler: safely(() => project.down()),
    },
    {
      name: "list_flows",
      description: "List the Flows the fl0 server knows: each one's id, its name, and whether it is valid and so can be run.",
      inputSchema: {},
      handler: safely(() => client.listFlows()),
    },
    {
      name: "start_run",
      description: "Start a Run of a Flow. Returns the Run's id at once; the Run goes on in the fl0 server, so follow it with get_run.",
      inputSchema: {
        flowId: z.string().describe("The Flow's id, as list_flows gives it"),
        trigger: z.record(z.string(), z.unknown()).optional().describe("The trigger data the Flow's Nodes read, such as { \"ticket\": \"FL0-1\" }; leave out for none"),
      },
      handler: safely(({ flowId, trigger }: { flowId: string; trigger?: Record<string, unknown> }) => client.startRun(flowId, trigger)),
    },
    {
      name: "get_run",
      description:
        "Follow a Run: its status, each Node waiting for an answer (its nodeId, question and options), the Nodes that failed, and its last few events. With no runId, lists the latest Runs, newest first.",
      inputSchema: { runId: z.string().optional().describe("The Run's id; leave out to list the latest Runs") },
      handler: safely(async ({ runId }: { runId?: string }) => (runId ? followRun(await client.getRun(runId)) : { runs: (await client.listRuns(LATEST_RUNS)).slice(0, LATEST_RUNS) })),
    },
    {
      name: "answer",
      description:
        "Answer a human Node that a Run is waiting on, so the Run goes on. Find the nodeId, question and options with get_run. The answer is text; one of the choices when the Node gives choices; an object of field name to text when it asks a form.",
      inputSchema: {
        runId: z.string().describe("The waiting Run's id"),
        nodeId: z.string().describe("The waiting Node's id, from get_run"),
        answer: z.union([z.string(), z.record(z.string(), z.string())]).describe("Text, a choice, or a form's values by field name"),
      },
      handler: safely(({ runId, nodeId, answer }: { runId: string; nodeId: string; answer: string | Record<string, string> }) => client.answer(runId, nodeId, answer, "claude-code")),
    },
    {
      name: "save_flow",
      description:
        "Save a Flow's graph to the fl0 server under the Flow's own id. Send the whole Flow with the version it was loaded at, or version 0 for a new Flow; the server validates it and returns the new version, or the issues to fix.",
      inputSchema: { flow: z.record(z.string(), z.unknown()).describe("The whole Flow: id, name, version, policy, nodes, edges and optional notes") },
      handler: safely(async ({ flow }: { flow: Record<string, unknown> }) => {
        if (typeof flow.id !== "string" || !flow.id) throw new Error("the flow needs an id to be saved under")
        const saved = await client.saveFlow(flow.id, flow)

        // The session sent the Flow, so only what the save changed goes back.
        return { id: saved.id, ok: saved.ok, version: saved.flow.version }
      }),
    },
  ]
}
