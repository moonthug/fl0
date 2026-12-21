import { userInfo } from "node:os"
import { flowHash, type FlowVersions } from "@fl0/db"
import { Flow, Id, copyFlow, type ChangedTrigger, type Issue } from "@fl0/graph"
import type { FlowFolder } from "./flows.ts"

type Deps = { flows: FlowFolder; versions: FlowVersions }

// userInfo throws for a uid with no passwd entry, as in some containers.
export function osUser(): string | undefined {
  try {
    return userInfo().username
  } catch {
    return undefined
  }
}

export type RestoreResult =
  | { ok: true; flow: Flow; from: number }
  | { ok: false; reason: "not found" | "no file" | "unreadable" | "unrecorded" }
  | { ok: false; reason: "invalid"; issues: Issue[] }
  | { ok: false; reason: "stale"; version: number | undefined }

// Writes an old version's graph as the Flow's next version, through FlowFolder.save so the stale check and atomic rename still apply.
export async function restoreVersion({ flows, versions }: Deps, id: string, version: number, hash?: string): Promise<RestoreResult> {
  const stored = versions.get(id, version, hash)
  if (!stored) return { ok: false, reason: "not found" }
  const live = await flows.get(id)
  if (!live) return { ok: false, reason: "no file" }
  if (!live.ok) return { ok: false, reason: "unreadable" }
  // A graph the history hasn't seen would be gone after this write, with nothing to restore it from.
  const liveHash = flowHash(live.flow)
  if (!versions.list(id).some(v => v.hash === liveHash)) return { ok: false, reason: "unrecorded" }

  // The file must still hold the graph just checked when it is written, not only the same version.
  const result = await flows.save(id, { ...stored.flow, version: live.flow.version }, { expectHash: liveHash })
  if (!result.ok) return result.reason === "not found" ? { ok: false, reason: "no file" } : result
  versions.see(result.flow, { source: "restore", by: osUser(), parentVersion: version, ...(stored.hash && { parentHash: stored.hash }) })

  return { ok: true, flow: result.flow, from: version }
}

export type CopyResult =
  | { ok: true; flow: Flow; changedTriggers: ChangedTrigger[] }
  | { ok: false; reason: "not found" | "exists" | "bad id" | "unreadable"; message: string }
  | { ok: false; reason: "invalid"; issues: Issue[] }

// Writes an old version's graph as v1 of a new Flow whose triggers are all manual, recorded with the Flow and version it came from.
export async function saveAsNewFlow({ flows, versions }: Deps, fromId: string, version: number, newId: string, opts: { hash?: string; name?: string } = {}): Promise<CopyResult> {
  const id = Id.safeParse(newId)
  if (!id.success) return { ok: false, reason: "bad id", message: `the id ${id.error.issues[0]!.message}` }
  const stored = versions.get(fromId, version, opts.hash)
  if (!stored) return { ok: false, reason: "not found", message: `${fromId} has no version ${version}` }
  // The history keeps graphs that no longer parse, which can't be copied.
  const old = Flow.safeParse(stored.flow)
  if (!old.success) return { ok: false, reason: "unreadable", message: `v${version} of ${fromId} no longer reads as a Flow` }
  if (await flows.get(newId)) return { ok: false, reason: "exists", message: `a Flow "${newId}" already exists` }
  // A removed Flow's history stays under its id, and a copy there would read as its next version.
  if (versions.list(newId).length > 0) return { ok: false, reason: "exists", message: `"${newId}" already has a history, from a Flow since removed: pick another id` }

  const { flow: copy, changedTriggers } = copyFlow(old.data, newId, opts.name?.trim() || undefined)
  const result = await flows.save(newId, copy)
  if (!result.ok) {
    if (result.reason === "invalid") return result
    // A save racing this one wrote the file first.
    return { ok: false, reason: "exists", message: `a Flow "${newId}" already exists` }
  }
  versions.see(result.flow, { source: "restore", by: osUser(), parentId: fromId, parentVersion: version, ...(stored.hash && { parentHash: stored.hash }) })

  return { ok: true, flow: result.flow, changedTriggers }
}
