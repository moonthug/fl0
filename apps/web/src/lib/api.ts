import type { Flow, HumanAnswer, Issue, OutputCatalog } from "@fl0/graph"
import type { RunDetail, RunSummary } from "./runLog.ts"
import type { SkillInfo } from "./skills.ts"

export type FlowSummary = { id: string; name: string; ok: boolean }

// The Flow a Run ran on. exact is false when that version was never recorded, and the Flow's current file stands in.
export type RunFlow = { flow: Flow; exact: boolean }

export type FlowEntry =
  | { id: string; ok: true; flow: Flow }
  | { id: string; ok: false; issues: Issue[] }

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path)
  if (!res.ok) throw new Error(`${path}: ${res.status}`)

  return res.json() as Promise<T>
}

// What a save answers: the flow as the server wrote it, or why it refused, with the issues when the flow was invalid.
export type SaveResult =
  | { ok: true; flow: Flow }
  | { ok: false; status: number; error: string; issues: Issue[] }

async function putFlow(flow: Flow): Promise<SaveResult> {
  const res = await fetch(`/api/flows/${flow.id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(flow),
  })
  const body = (await res.json().catch(() => ({}))) as { flow?: Flow; error?: string; issues?: Issue[] }

  if (res.ok && body.flow) return { ok: true, flow: body.flow }

  return { ok: false, status: res.status, error: body.error ?? `save failed: ${res.status}`, issues: body.issues ?? [] }
}

// Answers a waiting human node; the run goes on on the server.
async function postAnswer(runId: string, nodeId: string, answer: HumanAnswer): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await fetch(`/api/runs/${runId}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nodeId, answer }),
  })
  if (res.ok) return { ok: true }
  const body = (await res.json().catch(() => ({}))) as { error?: string }

  return { ok: false, error: body.error ?? `answer failed: ${res.status}` }
}

// A Run's Event stream: it replays the Run's Events, then sends each new one until run.finished.
export const socketUrl = (runId: string) => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/runs/${encodeURIComponent(runId)}`

export const api = {
  flows: () => getJson<FlowSummary[]>("/api/flows"),
  flow: (id: string) => getJson<FlowEntry>(`/api/flows/${id}`),
  save: putFlow,
  skills: () => getJson<SkillInfo[]>("/api/skills"),
  catalog: () => getJson<OutputCatalog>("/api/catalog"),
  channels: () => getJson<Record<string, Record<string, unknown>>>("/api/channels"),
  runs: () => getJson<RunSummary[]>("/api/runs"),
  run: (id: string) => getJson<RunDetail>(`/api/runs/${encodeURIComponent(id)}`),
  runFlow: (id: string) => getJson<RunFlow>(`/api/runs/${encodeURIComponent(id)}/flow`),
  answer: postAnswer,
}
