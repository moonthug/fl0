import { Flow } from "@fl0/graph"

// Two versions of a generic bug-fix Flow, for the tests of `fl0 flows diff`: v18 adds a way out of the review loop.
const v17Prompt = ["Review the fix for {{trigger.issue.key}}.", "Check the tests pass.", "Check the docs.", "Say whether it is approved."]
const v18Prompt = ["Review the fix for {{trigger.issue.key}}.", "Check the tests pass and cover the bug.", "Check the changelog.", "Look for regressions.", "Look for dead code.", "Name each finding.", "Say whether it is approved.", "Be brief."]

export function bugFix(version: 17 | 18): Flow {
  const later = version === 18
  const shift = later ? 40 : 0

  return Flow.parse({
    id: "bug-fix",
    name: "Bug fix",
    version,
    policy: { budgetUsd: later ? 25 : 20 },
    nodes: [
      { id: "start", type: "trigger", label: "Start", source: "manual", x: shift, y: 0 },
      { id: "review", type: "agent", label: "Review", prompt: (later ? v18Prompt : v17Prompt).join("\n"), output: {}, budgetUsd: later ? 4 : 3, x: 200 + shift, y: 0 },
      { id: "approved", type: "decision", label: "approved?", mode: "expr", expr: "nodes.review.output.approved", x: 400 + shift, y: 0 },
      { id: "done", type: "end", label: "Done", x: 600 + shift, y: 0 },
      ...(later ? [{ id: "give-up", type: "end", label: "Give up", outcome: "failed", reason: "review loop exhausted", x: 400, y: 200 }] : []),
    ],
    edges: [
      { id: "s-r", from: { node: "start", port: "out" }, to: { node: "review", port: "in" } },
      { id: "r-a", from: { node: "review", port: "out" }, to: { node: "approved", port: "in" } },
      { id: "yes", from: { node: "approved", port: "yes" }, to: { node: "done", port: "in" } },
      { id: "no", from: { node: "approved", port: "no" }, to: { node: later ? "give-up" : "review", port: "in" } },
    ],
  })
}
