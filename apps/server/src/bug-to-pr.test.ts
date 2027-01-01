import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Engine, type Executor, MemoryEventLog, SubflowExecutor, type Workspaces, basicExecutors } from "@fl0/engine"
import { commandOf, Flow, renderTemplate } from "@fl0/graph"
import { describe, expect, it } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/bug-to-pr.json", import.meta.url), "utf8"))
// The child Flows it publishes and reviews through, as they are in flows/.
const children = Object.fromEntries(["pr-publish", "pr-review"].map(id => [id, Flow.parse(JSON.parse(readFileSync(new URL(`../../../flows/${id}.json`, import.meta.url), "utf8")))]))
const IDENTITY = { name: "build-bot[bot]", email: "1+build-bot[bot]@users.noreply.github.com" }
const FINDING = { id: "c1", body: "--quiet still prints the summary line" }

// The real Flow with every Node stood in for by its id, so the test is about the order and what each Node is handed.
// `rejects` names the reviewers that ask for changes, on their first round only or on every round.
async function run(rejects: Record<string, "once" | "always"> = {}) {
  const ran: string[] = []
  const stores: Record<string, Record<string, string>> = {}
  const scripts: Record<string, string[]> = {}
  const prompts: Record<string, string[]> = {}
  const visits = (id: string) => ran.filter(r => r === id).length
  const agent: Executor<"agent"> = {
    run: async (node, ctx) => {
      ran.push(node.id)
      prompts[node.id] = [...(prompts[node.id] ?? []), renderTemplate(node.prompt, ctx.data)]
      const rejected = rejects[node.id] === "always" || (rejects[node.id] === "once" && visits(node.id) === 1)
      const review = { approved: !rejected, findings: [], summary: "Looked." }
      const outputs: Record<string, unknown> = {
        triage: { clear: true, summary: "quiet hides errors" },
        fix: { summary: "Errors print again under --quiet.", files: ["cli.ts"], fixed: visits("fix") > 1 ? [FINDING.id] : [] },
        score: { score: 2, why: "One flag." },
      }

      return { kind: "finished", output: outputs[node.id] ?? review }
    },
  }
  const script: Executor<"script"> = {
    run: async (node, ctx) => {
      ran.push(node.id)
      scripts[node.id] = commandOf(node).map(part => renderTemplate(part, ctx.data))

      return { kind: "finished", output: { exitCode: 0, stdout: "", durationMs: 1 } }
    },
  }
  const gate: Executor<"gate"> = {
    run: async node => {
      ran.push(node.id)

      return { kind: "finished", output: { exitCode: 0, stdout: "", durationMs: 1 } }
    },
  }
  const store: Executor<"store"> = {
    run: async (node, ctx) => {
      ran.push(node.id)
      stores[node.id] = Object.fromEntries(Object.entries(node.args ?? {}).map(([key, value]) => [key, renderTemplate(String(value), ctx.data)]))
      const approved = stores[node.id]!.approved === "true"
      const output = node.id === "committer" ? IDENTITY
        : node.id === "pr" ? { number: 7, url: "https://github.com/acme/widgets/pull/7" }
        : node.id === "push" ? { sha: "def456" }
        : node.op === "postReview" ? { approved, findings: approved ? [] : [FINDING], name: stores[node.id]!.name }
        : {}

      return { kind: "finished", output }
    },
  }
  const workspaces: Workspaces = {
    open: async ({ runId }) => ({ type: "worktree", path: mkdtempSync(join(tmpdir(), `fl0-${runId}-`)), branch: "fl0/PROJ-12", base: "abc", baseRef: "origin/main", baseCommit: "abc" }),
    close: async () => ({ removed: true }),
  }
  const log = new MemoryEventLog()
  const subflow = new SubflowExecutor({ flows: id => children[id], engine: () => engine, log })
  const engine: Engine = new Engine({ log, workspaces, sleep: async () => {}, executors: { ...basicExecutors, agent, script, gate, store, subflow } })
  const result = await engine.run(engine.start(Flow.parse(flowJson), { issue: { key: "PROJ-12", title: "--quiet hides errors", description: "" } }))

  return { result, ran, stores, scripts, prompts }
}

describe("the bug-to-pr Flow", () => {
  it("commits and pushes the fix before it opens the pull request", async () => {
    const { result, ran } = await run()
    const after = (id: string) => ran.slice(ran.indexOf(id) + 1)

    expect(result.status).toBe("succeeded")
    expect(after("gates").slice(0, 4)).toEqual(["committer", "publish", "push", "pr"])
  })

  it("commits as the GitHub App, under the ticket's key and title, and pushes the Run's branch", async () => {
    const { scripts, stores } = await run()

    expect(scripts.publish!.slice(4)).toEqual([IDENTITY.name, IDENTITY.email, "PROJ-12", "--quiet hides errors", "Errors print again under --quiet."])
    expect(stores.push).toMatchObject({ branch: "fl0/PROJ-12" })
    expect(stores.pr).toMatchObject({ head: "fl0/PROJ-12", title: "PROJ-12 --quiet hides errors", draft: "true" })
  })

  it("has the draft reviewed against the ticket, then the code and ChatGPT, and makes it ready only once they approve", async () => {
    const { result, ran } = await run()
    const after = (id: string) => ran.slice(ran.indexOf(id) + 1)

    expect(result.status).toBe("succeeded")
    expect(after("pr").slice(0, 4)).toEqual(["reply-fixed", "read-pr", "fetch-base", "score"])
    expect(ran.indexOf("ready-pr")).toBeGreaterThan(ran.indexOf("post-code"))
    expect(after("ready-pr")).toEqual(expect.arrayContaining(["ask-review", "board-review"]))
  })

  it("sends a fix the code review rejects back to fix with its findings, then replies to the one it fixed", async () => {
    const { result, ran, prompts, stores } = await run({ "code-review": "once" })

    expect(result.status).toBe("succeeded")
    expect(ran.filter(r => r === "fix")).toHaveLength(2)
    expect(prompts.fix![1]).toContain(FINDING.body)
    expect(stores["reply-fixed"]).toMatchObject({ number: "7", fixed: JSON.stringify([FINDING.id]) })
  })

  it("leaves the PR a draft, and says so on it, when the code review still asks for changes after two rounds", async () => {
    const { result, ran, stores } = await run({ "code-review": "always" })

    expect(ran).not.toContain("ready-pr")
    expect(stores["tell-pr"]!.body).toContain("stays a draft")
    expect(result.status).toBe("failed")
  })
})
