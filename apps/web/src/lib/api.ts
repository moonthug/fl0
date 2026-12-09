import type { Flow, Issue } from "@fl0/graph"

export type FlowSummary = { id: string; name: string; ok: boolean }

export type FlowEntry =
  | { id: string; ok: true; flow: Flow }
  | { id: string; ok: false; issues: Issue[] }

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path)
  if (!res.ok) throw new Error(`${path}: ${res.status}`)

  return res.json() as Promise<T>
}

export const api = {
  flows: () => getJson<FlowSummary[]>("/api/flows"),
  flow: (id: string) => getJson<FlowEntry>(`/api/flows/${id}`),
}
