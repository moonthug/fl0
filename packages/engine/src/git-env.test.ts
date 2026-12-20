import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { QueryFn } from "./providers/claude.ts"
import { runCommand } from "./executors/command.ts"
import { draftCommitEnv, draftCommitQuery } from "./git-env.ts"

describe("draftCommitEnv", () => {
  it("keeps the GIT_CONFIG_* pairs already set and adds the two that turn signing off", () => {
    const env = draftCommitEnv({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "x.y", GIT_CONFIG_VALUE_0: "z" })

    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_0: "x.y", GIT_CONFIG_VALUE_0: "z",
      GIT_CONFIG_KEY_1: "commit.gpgsign", GIT_CONFIG_VALUE_1: "false",
      GIT_CONFIG_KEY_2: "tag.gpgsign", GIT_CONFIG_VALUE_2: "false",
    })
  })

  it("starts at zero when nothing is set", () => {
    expect(draftCommitEnv({})).toEqual({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "commit.gpgsign", GIT_CONFIG_VALUE_0: "false",
      GIT_CONFIG_KEY_1: "tag.gpgsign", GIT_CONFIG_VALUE_1: "false",
    })
  })
})

describe("a run's commands", () => {
  it("see signing off, even in a repo whose own config turns it on", async () => {
    const repo = mkdtempSync(join(tmpdir(), "fl0-sign-"))
    try {
      execFileSync("git", ["init", "-q", repo])
      execFileSync("git", ["-C", repo, "config", "commit.gpgsign", "true"])
      execFileSync("git", ["-C", repo, "config", "tag.gpgsign", "true"])
      const ctx = { runId: "r1", data: { run: { id: "r1" }, trigger: {}, nodes: {} }, workspace: repo, policy: { budgetUsd: 1, minNodeUsd: 1, maxAgents: 2, guard: [], protect: [] }, remainingUsd: 1 }
      const get = (key: string) => runCommand(["git", "config", "--get", key], 10, ctx, new AbortController().signal)

      expect((await get("commit.gpgsign")).stdout.trim()).toBe("false")
      expect((await get("tag.gpgsign")).stdout.trim()).toBe("false")
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe("draftCommitQuery", () => {
  const capture = () => {
    const seen: Parameters<QueryFn>[0][] = []
    const stub: QueryFn = params => { seen.push(params); return (async function* () {})() }

    return { seen, stub }
  }
  const signingOff = (env: Record<string, string | undefined>) => {
    const n = Number(env.GIT_CONFIG_COUNT)
    expect(env[`GIT_CONFIG_KEY_${n - 2}`]).toBe("commit.gpgsign")
    expect(env[`GIT_CONFIG_VALUE_${n - 2}`]).toBe("false")
    expect(env[`GIT_CONFIG_KEY_${n - 1}`]).toBe("tag.gpgsign")
    expect(env[`GIT_CONFIG_VALUE_${n - 1}`]).toBe("false")
  }

  it("adds only the GIT_CONFIG_* pairs to the params env, so the query it wraps still sets the rest", async () => {
    const { seen, stub } = capture()

    for await (const _ of draftCommitQuery(stub)({ prompt: "hi", options: { cwd: "/w", env: { A: "1" } } })) void _

    const options = seen[0]!.options!
    expect(options.cwd).toBe("/w")
    const env = options.env as Record<string, string | undefined>
    expect(Object.keys(env).filter(k => k !== "A" && !k.startsWith("GIT_CONFIG_"))).toEqual([])
    expect(env.A).toBe("1")
    signingOff(env)
  })

  it("counts from the GIT_CONFIG_* pairs process.env already has", async () => {
    const { seen, stub } = capture()
    const saved = { ...process.env }
    Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "x.y", GIT_CONFIG_VALUE_0: "z" })
    try {
      for await (const _ of draftCommitQuery(stub)({ prompt: "hi" })) void _
    } finally {
      for (const k of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]
    }

    const env = seen[0]!.options!.env as Record<string, string | undefined>
    expect(env).toMatchObject({ GIT_CONFIG_COUNT: "3", GIT_CONFIG_KEY_0: "x.y", GIT_CONFIG_VALUE_0: "z" })
    signingOff(env)
  })

  it("with inheritEnv, puts process.env underneath, since the raw SDK's env replaces it", async () => {
    const { seen, stub } = capture()

    for await (const _ of draftCommitQuery(stub, { inheritEnv: true })({ prompt: "hi", options: { env: { A: "1", PATH: "/mine" } } })) void _

    const env = seen[0]!.options!.env as Record<string, string | undefined>
    expect(env.HOME).toBe(process.env.HOME)
    expect(env).toMatchObject({ A: "1", PATH: "/mine" })
    signingOff(env)
  })
})
