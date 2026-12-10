import type { Flow, Issue, OutputCatalog } from "@fl0/graph"
import type { RunDetail, RunSummary } from "./runLog.ts"
import type { SkillInfo } from "./skills.ts"

export type FlowSummary = { id: string; name: string; ok: boolean }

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

export const api = {
  flows: () => getJson<FlowSummary[]>("/api/flows"),
  flow: (id: string) => getJson<FlowEntry>(`/api/flows/${id}`),
  save: putFlow,
  skills: () => getJson<SkillInfo[]>("/api/skills"),
  catalog: () => getJson<OutputCatalog>("/api/catalog"),
  runs: () => getJson<RunSummary[]>("/api/runs"),
  run: (id: string) => getJson<RunDetail>(`/api/runs/${encodeURIComponent(id)}`),
}
