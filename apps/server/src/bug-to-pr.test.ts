import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Engine, type Executor, MemoryEventLog, type Workspaces, basicExecutors } from "@fl0/engine"
import { commandOf, Flow, renderTemplate } from "@fl0/graph"
import { describe, expect, it } from "vitest"

const flowJson = JSON.parse(readFileSync(new URL("../../../flows/bug-to-pr.json", import.meta.url), "utf8"))
const IDENTITY = { name: "build-bot[bot]", email: "1+build-bot[bot]@users.noreply.github.com" }

// The real Flow with every Node stood in for by its id, so the test is about the order and what each Node is handed.
async function run() {
  const ran: string[] = []
  const stores: Record<string, Record<string, string>> = {}
  const scripts: Record<string, string[]> = {}
  const agent: Executor<"agent"> = {
    run: async node => {
      ran.push(node.id)

      return { kind: "finished", output: node.id === "triage" ? { clear: true, summary: "quiet hides errors" } : { summary: "Errors print again under --quiet.", files: ["cli.ts"] } }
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
      const output = node.id === "committer" ? IDENTITY : node.id === "pr" ? { number: 7, url: "https://github.com/acme/widgets/pull/7" } : {}

      return { kind: "finished", output }
    },
  }
  const workspaces: Workspaces = {
    open: async ({ runId }) => ({ type: "worktree", path: mkdtempSync(join(tmpdir(), `fl0-${runId}-`)), branch: "fl0/PROJ-12", base: "abc", baseRef: "origin/main", baseCommit: "abc" }),
    close: async () => ({ removed: true }),
  }
  const engine = new Engine({ log: new MemoryEventLog(), workspaces, sleep: async () => {}, executors: { ...basicExecutors, agent, script, gate, store } })
  const result = await engine.run(engine.start(Flow.parse(flowJson), { issue: { key: "PROJ-12", title: "--quiet hides errors", description: "" } }))

  return { result, ran, stores, scripts }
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
    expect(stores.pr).toMatchObject({ head: "fl0/PROJ-12", title: "PROJ-12 --quiet hides errors" })
  })
})
