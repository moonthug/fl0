import { projectDir, projectUrl } from "./project.ts"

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
  // The newest Runs, a page of them; the server sends its default page without a limit.
  listRuns(limit?: number): Promise<RunSummary[]>
  answer(runId: string, nodeId: string, answer: Answer, by?: string): Promise<Answered>
  saveFlow(id: string, flow: unknown): Promise<Saved>
}

// FL0_URL if set, else the server `fl0 up` started for the session's folder. No default: it could be another folder's server.
export function baseUrlFrom(env: Record<string, string | undefined>): string {
  const dir = projectDir(env)
  const url = env.FL0_URL?.trim() || projectUrl(dir)
  if (!url) throw new ApiError(`fl0 isn't running for ${dir}; start it with /fl0 up`)

  return url.replace(/\/+$/, "")
}

export function createClient({ baseUrl, fetch = globalThis.fetch as Fetch }: { baseUrl?: string; fetch?: Fetch } = {}): Client {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    // Looked up on each call, so a server started after this session is found.
    const base = baseUrl ?? baseUrlFrom(process.env)
    let res: Response
    try {
      res = await fetch(`${base}${path}`, { method, ...(body !== undefined && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) })
    } catch {
      // fetch only throws when nothing answered, and the likeliest cause is that the server isn't running.
      throw new ApiError(`no fl0 server at ${base}; start it with /fl0 up`)
    }

    const json = (await res.json().catch(() => undefined)) as { error?: unknown; issues?: Issue[] } | undefined
    if (res.ok && json !== undefined) return json as T

    throw new ApiError(typeof json?.error === "string" ? json.error : `the fl0 API answered ${res.status}`, res.status, json?.issues)
  }
  const id = encodeURIComponent

  return {
    listFlows: () => call("GET", "/api/flows"),
    startRun: (flowId, trigger) => call("POST", `/api/flows/${id(flowId)}/runs`, { trigger: trigger ?? {} }),
    getRun: runId => call("GET", `/api/runs/${id(runId)}`),
    listRuns: async limit => (await call<{ items: RunSummary[] }>("GET", `/api/runs${limit ? `?limit=${limit}` : ""}`)).items,
    answer: (runId, nodeId, answer, by) => call("POST", `/api/runs/${id(runId)}/answer`, { nodeId, answer, ...(by && { by }) }),
    saveFlow: (flowId, flow) => call("PUT", `/api/flows/${id(flowId)}`, flow),
  }
}
