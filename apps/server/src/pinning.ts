import type { Flow } from "@fl0/graph"
import { release, runsOwnRepo } from "./paths.ts"

export type Pinning = { ownRepo: boolean; release?: string; unpinned: boolean }

// Where this fl0 runs from, read on each call so FL0_UNPINNED can change between runs.
export const currentPinning = (): Pinning => ({ ownRepo: runsOwnRepo(), release, unpinned: !!process.env.FL0_UNPINNED })

// ADR 0001: a flow that edits fl0 runs from a pinned release, never from the checkout it branches from.
export function needsRelease(flow: Pick<Flow, "workspace">, pinning: Pinning): boolean {
  return flow.workspace.type === "worktree" && pinning.ownRepo && !pinning.release && !pinning.unpinned
}
