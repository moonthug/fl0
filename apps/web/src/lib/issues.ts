import { deadEnds, issueTarget, type Flow, type Issue, type Validation } from "@fl0/graph"

export type IssueTargets = { nodes: Set<string>; edges: Set<string> }

// The nodes and edges the issues point at, so the canvas can mark them.
export function issueTargets(flow: Flow, issues: readonly Issue[]): IssueTargets {
  const marked: IssueTargets = { nodes: new Set(), edges: new Set() }

  for (const issue of issues) {
    const id = resolveTarget(flow, issue)
    if (id) marked[id.kind === "node" ? "nodes" : "edges"].add(id.id)
  }

  return marked
}

// Like issueTarget, but a parse error's array index becomes the id at that index.
export function resolveTarget(flow: Flow, issue: Issue): { kind: "node" | "edge"; id: string } | undefined {
  const target = issueTarget(issue.path)
  if (!target) return undefined
  const list = target.kind === "node" ? flow.nodes : flow.edges
  if (list.some(item => item.id === target.id)) return target
  const at = /^\d+$/.test(target.id) ? list[Number(target.id)] : undefined

  return at ? { kind: target.kind, id: at.id } : undefined
}

// What the canvas marks: the errors, and the dead ends, which are warnings so far but show as other issues do.
export function markedIssues(flow: Flow, validation: Validation): Issue[] {
  return validation.ok ? validation.warnings.filter(w => DEAD_END.test(w.message)) : [...validation.issues, ...deadEnds(flow)]
}

const DEAD_END = /has nowhere to go; add an End$/
