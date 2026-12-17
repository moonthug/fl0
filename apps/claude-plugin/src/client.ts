export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

export type Issue = { path: string; message: string }

export type FlowEntry = { id: string; ok: boolean; name: string }

export type RunSummary = {
  id: string
  flowId: string
  flowVersion: number
  status: string
  startedAt: string
  finishedAt?: string
  overspentUsd?: number
  subject?: string
}

// Loose on purpose: the plugin reads a few fields and must not break when the engine adds an event.
export type RunEvent = { kind: string; seq: number; at: string; nodeId?: string; [field: string]: unknown }

export type Run = RunSummary & { events: RunEvent[] }

export type Answer = string | Record<string, string>

export type Answered = { runId: string; queued?: boolean; owner?: string }

export type Saved = { id: string; ok: true; flow: { version?: number } }

// What the API refused, in its own words; issues are a Flow's validation problems.
export class ApiError extends Error {
  constructor(message: string, readonly status?: number, readonly issues?: Issue[]) {
    super(message)
    this.name = "ApiError"
  }
}

export interface Client {
  listFlows(): Promise<FlowEntry[]>
  startRun(flowId: string, trigger?: unknown): Promise<{ runId: string }>
  getRun(runId: string): Promise<Run>
  listRuns(): Promise<RunSummary[]>
  answer(runId: string, nodeId: string, answer: Answer, by?: string): Promise<Answered>
  saveFlow(id: string, flow: unknown): Promise<Saved>
}

const DEFAULT_URL = "http://localhost:4317"

// The server listens on FL0_PORT's default unless FL0_URL says where else it is.
export function baseUrlFrom(env: Record<string, string | undefined>): string {
  return (env.FL0_URL?.trim() || DEFAULT_URL).replace(/\/+$/, "")
}

export function createClient({ baseUrl = baseUrlFrom(process.env), fetch = globalThis.fetch as Fetch }: { baseUrl?: string; fetch?: Fetch } = {}): Client {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let res: Response
    try {
      res = await fetch(`${baseUrl}${path}`, { method, ...(body !== undefined && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) })
    } catch {
      // fetch only throws when nothing answered, and the likeliest cause is that the server isn't running.
      throw new ApiError(`no fl0 server at ${baseUrl}; start it with pnpm dev`)
    }

    const json = (await res.json().catch(() => undefined)) as { error?: unknown; issues?: Issue[] } | undefined
    if (res.ok && json !== undefined) return json as T

    throw new ApiError(typeof json?.error === "string" ? json.error : `the fl0 API answered ${res.status}`, res.status, json?.issues)
  }
  const id = encodeURIComponent

  return {
    listFlows: () => call("GET", "/api/flows"),
    startRun: (flowId, trigger) => call("POST", `/api/flows/${id(flowId)}/runs`, trigger),
    getRun: runId => call("GET", `/api/runs/${id(runId)}`),
    listRuns: () => call("GET", "/api/runs"),
    answer: (runId, nodeId, answer, by) => call("POST", `/api/runs/${id(runId)}/answer`, { nodeId, answer, ...(by && { by }) }),
    saveFlow: (flowId, flow) => call("PUT", `/api/flows/${id(flowId)}`, flow),
  }
}
