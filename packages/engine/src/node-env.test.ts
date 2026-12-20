import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { QueryFn } from "./providers/claude.ts"
import { runCommand } from "./executors/command.ts"
import { draftCommitQuery } from "./git-env.ts"
import { nodeEnv, nodeQuery } from "./node-env.ts"

// What config.apply() leaves in the watcher's and server's own environment.
const OWN = { FL0_REPO: "/folder", FL0_DB: "/folder/.fl0/fl0.sqlite", FL0_FLOWS: "/folder/flows", FL0_WORKTREES: "/folder/.fl0/worktrees", FL0_CWD: "/folder", FL0_GITHUB_APP_KEY: "key", FL0_ITSAPLAN_TOKEN: "token" }

describe("what a Node sees of the fl0 that runs it", () => {
  const before = { ...process.env }
  beforeEach(() => Object.assign(process.env, OWN))
  afterEach(() => {
    for (const name of Object.keys(OWN)) delete process.env[name]
    Object.assign(process.env, before)
  })

  it("is none of its folder's paths or adapter secrets, and all of the rest", () => {
    const env = nodeEnv({ ...OWN, PATH: "/bin", CLAUDE_CONFIG_DIR: "/c", FL0_RUN_ID: "r1", FL0_CHROMIUM: "/chromium" })

    expect(env).toEqual({ PATH: "/bin", CLAUDE_CONFIG_DIR: "/c", FL0_RUN_ID: "r1", FL0_CHROMIUM: "/chromium" })
  })

  it("holds for a script Node: its environment has no FL0_DB, only its own Run's id", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "fl0-node-env-"))
    const ctx = { runId: "r1", data: { run: { id: "r1" }, trigger: {}, nodes: {} }, workspace, policy: { budgetUsd: 1, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] }, remainingUsd: 1 }

    const { stdout } = await runCommand(["node", "-e", "console.log(JSON.stringify(Object.keys(process.env).filter(n => n.startsWith('FL0_')).sort()), !!process.env.PATH)"], 10, ctx, new AbortController().signal)

    expect(stdout.trim()).toBe(`["FL0_RUN_ID"] true`)
  })

  describe("for an agent Node", () => {
    const capture = () => {
      const seen: Parameters<QueryFn>[0][] = []
      const stub: QueryFn = params => { seen.push(params); return (async function* () {})() }

      return { seen, stub }
    }
    const own = (env: Record<string, string | undefined>) => Object.keys(env).filter(name => name in OWN)

    it("holds when the query is given no env, where the SDK would hand on the whole of process.env", async () => {
      const { seen, stub } = capture()

      for await (const _ of nodeQuery(stub)({ prompt: "hi" })) void _

      expect(own(seen[0]!.options!.env!)).toEqual([])
      expect(seen[0]!.options!.env!.PATH).toBe(process.env.PATH)
    })

    it("holds under the wrappers that add process.env themselves, as the engine's own agent query does", async () => {
      const { seen, stub } = capture()

      for await (const _ of draftCommitQuery(nodeQuery(stub), { inheritEnv: true })({ prompt: "hi", options: { env: { A: "1", FL0_RUN_ID: "r1" } } })) void _

      const env = seen[0]!.options!.env!
      expect(own(env)).toEqual([])
      expect(env).toMatchObject({ A: "1", FL0_RUN_ID: "r1", PATH: process.env.PATH })
    })
  })
})
