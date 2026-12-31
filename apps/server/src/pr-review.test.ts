import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Engine, type Executor, MemoryEventLog, SharedFolder, SubflowExecutor, basicExecutors } from "@fl0/engine"
import { Flow } from "@fl0/graph"
import { describe, expect, it } from "vitest"

const read = (id: string) => Flow.parse(JSON.parse(readFileSync(new URL(`../../../flows/${id}.json`, import.meta.url), "utf8")))
// Works in the test's own folder, as there is no parent worktree here.
const review: Flow = { ...read("pr-review"), workspace: { type: "shared" } }
const at = { x: 0, y: 0 }
const parent = Flow.parse({
  id: "parent", name: "Parent", version: 1, policy: { budgetUsd: 20 },
  nodes: [
    { id: "start", type: "trigger", label: "Start", source: "manual", config: {}, ...at },
    { id: "review", type: "subflow", label: "Review", flow: "pr-review", input: { issue: "{{trigger.issue}}", number: "7", sha: "abc", screenshots: "pr/7" }, ...at },
  ],
  edges: [{ id: "s-r", from: "start", to: "review" }],
})
const POSTS: Record<string, string> = { "post-review": "review", "post-code": "code-review", "post-gpt": "gpt-review", "post-browser": "browser-review" }
const finding = (by: string) => ({ id: `${by}-1`, body: `${by} finding` })

// What the parent reads from pr-review when these reviewers ask for changes; every reviewer is stood in for.
async function outputs(rejects: string[], changed = "apps/web/src/App.tsx") {
  const agent: Executor<"agent"> = { run: async node => ({ kind: "finished", output: node.id === "browser-review" ? { screenshots: ["r1.png"] } : { score: 2 } }) }
  const script: Executor<"script"> = { run: async node => ({ kind: "finished", output: { exitCode: 0, stdout: node.id === "scope" ? changed : "", durationMs: 1 } }) }
  const store: Executor<"store"> = {
    run: async node => {
      const by = POSTS[node.id]
      if (!by) return { kind: "finished", output: {} }
      const approved = !rejects.includes(by)

      return { kind: "finished", output: { approved, name: by, url: `https://example.com/${by}`, markdown: approved ? "" : `- ${by} finding`, findings: approved ? [] : [finding(by)] } }
    },
  }
  const log = new MemoryEventLog()
  const subflow = new SubflowExecutor({ flows: id => (id === "pr-review" ? review : undefined), engine: () => engine, log })
  const engine: Engine = new Engine({ log, workspaces: new SharedFolder(mkdtempSync(join(tmpdir(), "fl0-pr-review-"))), executors: { ...basicExecutors, agent, script, store, subflow } })
  const runId = engine.start(parent, { issue: { key: "PROJ-12", title: "Quiet", description: "" } })
  await engine.run(runId)
  const ended = log.read(runId).find(e => (e.kind === "node.finished" || e.kind === "node.failed") && e.nodeId === "review")
  if (ended?.kind !== "node.finished") throw new Error(JSON.stringify(ended))

  return ended.output
}

describe("the pr-review Subflow", () => {
  // A round stops at the first review that rejects it, so later ones have nothing to give.
  it.each([
    ["ticket", "review", {}],
    ["code", "code-review", { ticket: [], gpt: [] }],
    ["browser", "browser-review", { ticket: [], code: [], gpt: [], screenshots: ["r1.png"] }],
  ])("says the %s review asked for changes, with its findings", async (asks, by, others) => {
    expect(await outputs([by])).toEqual({
      approved: false, asks,
      findings: { ...others, [asks]: [finding(by)] },
      open: { name: by, url: `https://example.com/${by}`, markdown: `- ${by} finding` },
    })
  })

  it("approves with nothing open when every review does", async () => {
    expect(await outputs([])).toMatchObject({ approved: true, asks: "none", open: {} })
  })

  it("approves without a browser review when the canvas didn't change", async () => {
    expect(await outputs([], "packages/graph/src/schema.ts")).toEqual({ approved: true, asks: "none", findings: { ticket: [], code: [], gpt: [] }, open: {} })
  })

  it("passes on what ChatGPT found, but doesn't wait on it", async () => {
    expect(await outputs(["gpt-review"])).toMatchObject({ approved: true, asks: "none", findings: { gpt: [finding("gpt-review")] }, open: { name: "gpt-review" } })
  })
})
