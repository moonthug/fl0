import { Flow } from "@fl0/graph"
import { emptyFlow } from "./draft.ts"

// Two versions of a generic bug-fix Flow: Lint only is removed, Review's prompt changes and Give up is added.
export const bugFix = (over: Partial<Flow> = {}): Flow => Flow.parse({
  ...emptyFlow(),
  id: "bug-fix",
  name: "Bug fix",
  nodes: [
    { id: "triage", type: "agent", label: "Triage", prompt: "Read the bug.\nFind the cause.", output: {}, x: 0, y: 0 },
    { id: "lint", type: "script", label: "Lint only", cmd: ["pnpm", "lint"], x: 300, y: 0 },
    { id: "review", type: "agent", label: "Review", prompt: "Review the fix.\nCheck the tests.\nApprove it.", output: {}, x: 600, y: 0 },
  ] as Flow["nodes"],
  edges: [
    { id: "triage-lint", from: { node: "triage", port: "out" }, to: { node: "lint", port: "in" } },
    { id: "lint-review", from: { node: "lint", port: "out" }, to: { node: "review", port: "in" } },
  ],
  ...over,
})

export const bugFixNext = (): Flow => {
  const before = bugFix()
  return Flow.parse({
    ...before,
    version: 2,
    policy: { ...before.policy, budgetUsd: before.policy.budgetUsd + 1 },
    nodes: [
      before.nodes[0]!,
      { ...before.nodes[2]!, prompt: "Review the fix.\nCheck every test.\nApprove it.\nOr give up." } as Flow["nodes"][number],
      { id: "give-up", type: "end", label: "Give up", outcome: "failed", x: 600, y: 200 } as Flow["nodes"][number],
    ],
    edges: [{ id: "triage-review", from: { node: "triage", port: "out" }, to: { node: "review", port: "in" } }, { id: "review-give-up", from: { node: "review", port: "out" }, to: { node: "give-up", port: "in" } }],
  })
}
