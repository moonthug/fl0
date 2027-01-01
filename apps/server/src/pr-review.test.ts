import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Engine, type Executor, MemoryEventLog, SharedFolder, SubflowExecutor, basicExecutors } from "@fl0/engine"
import { commandOf, Flow, renderTemplate } from "@fl0/graph"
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
  edges: [{ id: "s-r", from: { node: "start", port: "out" }, to: { node: "review", port: "in" } }],
})
const POSTS: Record<string, string> = { "post-review": "review", "post-code": "code-review", "post-gpt": "gpt-review", "post-browser": "browser-review" }
const finding = (by: string) => ({ id: `${by}-1`, body: `${by} finding` })

// What the parent reads from pr-review when these reviewers ask for changes, and what each Node was told; every reviewer is stood in for.
async function run(rejects: string[], changed = "apps/web/src/App.tsx", base = "main") {
  const told: Record<string, string> = {}
  const agent: Executor<"agent"> = {
    run: async (node, ctx) => {
      told[node.id] = renderTemplate(node.prompt, ctx.data)

      return { kind: "finished", output: node.id === "browser-review" ? { screenshots: ["r1.png"] } : { score: 2 } }
    },
  }
  const script: Executor<"script"> = {
    run: async (node, ctx) => {
      told[node.id] = commandOf(node).map(part => renderTemplate(part, ctx.data)).join(" ")

      return { kind: "finished", output: { exitCode: 0, stdout: node.id === "scope" ? changed : "", durationMs: 1 } }
    },
  }
  const store: Executor<"store"> = {
    run: async node => {
      const by = POSTS[node.id]
      if (!by) return { kind: "finished", output: node.op === "readPullRequest" ? { base } : {} }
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

  return { output: ended.output, told }
}

const outputs = async (rejects: string[], changed?: string) => (await run(rejects, changed)).output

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

  it.each(["main", "fl0/proj-11"])("has every reviewer and the changed-files script compare with the PR's own base, %s", async base => {
    const { told } = await run([], undefined, base)

    for (const id of ["score", "review", "code-review", "browser-review"]) expect(told[id]).toContain(`git diff --cached $(git merge-base HEAD origin/${base})`)
    expect(told["gpt-review"]).toContain(`\`git diff origin/${base}...HEAD\` and \`git log origin/${base}..HEAD\``)
    expect(Object.entries(told).filter(([, text]) => base !== "main" && text.includes("origin/main"))).toEqual([])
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

describe("the pr-review Subflow's git commands", () => {
  const sh = (cwd: string, file: string, ...args: string[]) => execFileSync(file, args, { cwd, encoding: "utf8", stdio: "pipe" }).trim()
  const git = (cwd: string, ...args: string[]) => sh(cwd, "git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args)
  const command = (id: string, base: string) => {
    const node = review.nodes.find(n => n.id === id)
    if (node?.type !== "script") throw new Error(`no script ${id}`)

    return commandOf(node).map(part => renderTemplate(part, { nodes: { "read-pr": { output: { base } } } }))
  }

  function commit(cwd: string, file: string) {
    writeFileSync(join(cwd, file), file)
    git(cwd, "add", "-A")
    git(cwd, "commit", "-qm", file)
  }

  // main, a blocker's branch with a commit on it, and a ticket's branch on top of that; the clone has only ever fetched main.
  function stacked() {
    const origin = mkdtempSync(join(tmpdir(), "fl0-origin-"))
    git(origin, "init", "-q", "-b", "main")
    commit(origin, "main.txt")
    const work = mkdtempSync(join(tmpdir(), "fl0-work-"))
    git(work, "clone", "-q", origin, ".")
    git(origin, "switch", "-q", "-c", "fl0/proj-11")
    commit(origin, "blocker.txt")
    git(work, "fetch", "-q", origin, "fl0/proj-11")
    git(work, "switch", "-q", "-c", "fl0/proj-12", "FETCH_HEAD")
    commit(work, "ticket.txt")

    return { origin, work, run: (id: string, base: string) => sh(work, command(id, base)[0]!, ...command(id, base).slice(1)) }
  }

  it("list a stacked PR's own files, without its blocker's, once its base is fetched", () => {
    const { run } = stacked()
    run("fetch-base", "fl0/proj-11")

    expect(run("scope", "fl0/proj-11")).toBe("ticket.txt")
    expect(run("scope", "main").split("\n")).toEqual(["blocker.txt", "ticket.txt"])
  })

  it("go on with the base as last fetched when the remote can't be reached, and fail when it never was", () => {
    const { work, run } = stacked()
    git(work, "remote", "set-url", "origin", join(work, "gone"))

    expect(() => run("fetch-base", "main")).not.toThrow()
    expect(() => run("fetch-base", "fl0/proj-11")).toThrow()
  })
})
