import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { validateFlow } from "./validate.ts"

const bugToPr = JSON.parse(readFileSync(new URL("../../../flows/bug-to-pr.json", import.meta.url), "utf8"))
const clone = () => structuredClone(bugToPr)

describe("validateFlow", () => {
  it("accepts the bug-to-pr flow", () => {
    const result = validateFlow(bugToPr)

    expect(result.ok ? [] : result.issues).toEqual([])
  })

  it("rejects an edge to an unknown node", () => {
    const f = clone()
    f.edges.push({ id: "bad", from: "fix", to: "nowhere" })

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "edges.bad.to" }] })
  })

  it("rejects a loop with no traversal limit", () => {
    const f = clone()
    delete f.edges.find((e: { id: string }) => e.id === "gates-fail").maxTraversals

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ message: expect.stringContaining("unbounded loop") }] })
  })

  it("rejects a skill that isn't in the given list, and skips the check without one", () => {
    const f = clone()
    f.nodes.find((n: { id: string }) => n.id === "fix").skills = ["tdd", "ghost"]

    expect(validateFlow(f, { skills: ["tdd"] })).toMatchObject({
      ok: false,
      issues: [{ path: "nodes.fix.skills", message: 'unknown skill "ghost"' }],
    })
    expect(validateFlow(f).ok).toBe(true)
  })

  it("rejects a guard pattern that isn't a valid regex", () => {
    const f = clone()
    f.policy.guard.push("git push (")

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: `policy.guard.${f.policy.guard.length - 1}` }] })
  })

  it("rejects a template that reads a node that does not exist", () => {
    const f = clone()
    f.nodes.find((n: { id: string }) => n.id === "fix").prompt = "Use {{nodes.ghost.output}}"

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "nodes.fix.prompt" }] })
  })

  it("rejects a branch name that reads a node's output", () => {
    const f = clone()
    f.workspace = { type: "worktree", branch: "fl0/{{nodes.triage.output.summary}}" }

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ path: "workspace.branch" }] })
  })

  it("gives a flow without a workspace the shared folder", () => {
    const f = clone()
    delete f.workspace
    const result = validateFlow(f)

    expect(result.ok && result.flow.workspace).toEqual({ type: "shared" })
  })

  it("rejects invalid JSONata in an edge condition", () => {
    const f = clone()
    f.edges[0].when = "output = ("

    expect(validateFlow(f)).toMatchObject({ ok: false, issues: [{ message: expect.stringContaining("invalid JSONata") }] })
  })
})
