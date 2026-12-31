import type { Flow } from "@fl0/graph"

// The folder a run's nodes work in. `base` is the commit the branch stood at when the run took it;
// `baseCommit` is what `baseRef` (such as origin/main) pointed at, and `fetchError` says why that wasn't freshly fetched.
// Both are optional because events logged before runs recorded them still replay.
// `dropped` lists protected paths a kept worktree had changed, left out when its changes went back over the new base; `droppedRef` still holds those copies.
export type Workspace =
  | { type: "shared"; path: string }
  | { type: "worktree"; path: string; branch: string; base: string; baseRef?: string; baseCommit?: string; fetchError?: string; dropped?: string[]; droppedRef?: string }

export type OpenRequest = { runId: string; flow: Flow; trigger: unknown }

// A workspace that is kept says why, unless keeping it is normal, as for the shared folder.
export type Closed = { removed: true } | { removed: false; reason?: string }

// Hands each run a workspace and takes it back when the run finishes; the engine never runs git itself.
export interface Workspaces {
  open(request: OpenRequest): Promise<Workspace>
  close(workspace: Workspace): Promise<Closed>
}

// One folder every run shares, for flows that don't work a repo, such as self-check.
export class SharedFolder implements Workspaces {
  constructor(private readonly path: string) {}

  async open(): Promise<Workspace> {
    return { type: "shared", path: this.path }
  }

  async close(): Promise<Closed> {
    return { removed: false }
  }
}

// Picks the workspace kind each flow asks for in its `workspace` field.
export class FlowWorkspaces implements Workspaces {
  constructor(private readonly kinds: { shared: Workspaces; worktree?: Workspaces }) {}

  open(request: OpenRequest): Promise<Workspace> {
    const { type } = request.flow.workspace
    if (type === "inherit") throw new Error("inherit is resolved by the engine, from the parent Run's workspace")

    return this.of(type).open(request)
  }

  close(workspace: Workspace): Promise<Closed> {
    return this.of(workspace.type).close(workspace)
  }

  private of(type: Workspace["type"]): Workspaces {
    const kind = this.kinds[type]
    if (!kind) throw new Error(`no ${type} workspaces configured`)

    return kind
  }
}
