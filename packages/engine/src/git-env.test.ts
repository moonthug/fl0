import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { QueryFn } from "./executors/agent.ts"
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
      const ctx = { runId: "r1", data: { run: { id: "r1" }, trigger: {}, nodes: {} }, workspace: repo, policy: { budgetUsd: 1, guard: [], protect: [] }, remainingUsd: 1 }
      const get = (key: string) => runCommand(["git", "config", "--get", key], 10, ctx, new AbortController().signal)

      expect((await get("commit.gpgsign")).stdout.trim()).toBe("false")
      expect((await get("tag.gpgsign")).stdout.trim()).toBe("false")
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe("draftCommitQuery", () => {
  it("hands an agent's query the env with signing off, keeping the rest of its options", async () => {
    const seen: Parameters<QueryFn>[0][] = []
    const stub: QueryFn = params => { seen.push(params); return (async function* () {})() }

    for await (const _ of draftCommitQuery(stub)({ prompt: "hi", options: { cwd: "/w", env: { A: "1" } } })) void _

    const options = seen[0]!.options!
    expect(options.cwd).toBe("/w")
    expect(options.env).toMatchObject({ A: "1", PATH: process.env.PATH })
    expect(options.env!.GIT_CONFIG_KEY_0 ?? "").not.toBe("")
    const env = options.env as Record<string, string>
    const n = Number(env.GIT_CONFIG_COUNT)
    expect(env[`GIT_CONFIG_KEY_${n - 2}`]).toBe("commit.gpgsign")
    expect(env[`GIT_CONFIG_VALUE_${n - 2}`]).toBe("false")
  })
})
