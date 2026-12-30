import type { Flow, Issue } from "@fl0/graph"
import { resolveTarget } from "../lib/issues.ts"
import { NodeName, nodeIn } from "./NodeName.tsx"

// A validation issue: a Node's by its name and the field at fault, any other by its path.
export function IssueText({ flow, issue }: { flow: Flow; issue: Issue }) {
  const target = resolveTarget(flow, issue)
  const named = target?.kind === "node" ? nodeIn(flow)(target.id) : undefined
  if (!target || !named) return <><code>{issue.path || "(root)"}</code> {issue.message}</>
  const field = issue.path.split(".").slice(2).join(".")
  // The message may open with the id the name already gives.
  const message = [`${target.id}: `, `${target.id} `].reduce((text, start) => (text.startsWith(start) ? text.slice(start.length) : text), issue.message)

  return <><NodeName {...named} /> {field && <code>{field}</code>} {message}</>
}
