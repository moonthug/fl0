import { openDb, recentEnds, schema, type RunEnd } from "@fl0/db"
import { describe, expect, it } from "vitest"
import { checkFailures, type PauseSwitch } from "./failure-pause.ts"
import { FlowSwitch } from "./flow-switch.ts"

const end = (id: string, status: string, minute: number): RunEnd => ({ id, status, finishedAt: `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z` })

// A switch in memory, and ends read as recentEnds reads them: newest end first, after since, up to limit.
function setup(runs: RunEnd[], on: { at: string | null } = { at: null }) {
  const state: { enabled: boolean; by: string | null; at: string | null; runIds?: string[] } = { enabled: true, by: null, at: on.at }
  const switches: PauseSwitch = {
    state: () => state,
    set: (_flowId, enabled, by, runIds) => Object.assign(state, { enabled, by, runIds }),
  }
  const ends = (_flowId: string, { since, limit }: { since?: string; limit: number }) =>
    runs.filter(r => !since || r.finishedAt > since).sort((a, b) => b.finishedAt.localeCompare(a.finishedAt)).slice(0, limit)
  const notes: string[] = []

  return { state, check: (policy?: number, fallback?: number) => checkFailures({ flowId: "f", policy, fallback, switches, ends, note: (m, ids) => notes.push(`${m} ${ids.join(",")}`) }), notes }
}

describe("checkFailures", () => {
  it("leaves a Flow on while its failures in a row are under the limit", () => {
    const { state, check } = setup([end("a", "failed", 1), end("b", "succeeded", 0)])
    check(2)

    expect(state.enabled).toBe(true)
  })

  it("switches the Flow off at the limit, saying why and with the failed Runs", () => {
    const { state, check, notes } = setup([end("a", "failed", 1), end("b", "failed", 2)])
    check(2)

    expect(state).toMatchObject({ enabled: false, by: "fl0 (2 failed Runs in a row)", runIds: ["b", "a"] })
    expect(notes).toEqual([expect.stringContaining("b,a")])
  })

  it.each(["stopped", "stuck", "succeeded"])("keeps the Flow on when a %s Run sits between two failures, as it isn't a failure", status => {
    // Newest first: failed, then the other Run, then failed; counted as failures, the two would reach the limit.
    const { state, check, notes } = setup([end("old", "failed", 1), end("between", status, 2), end("new", "failed", 3)])
    check(2)

    expect(state).toMatchObject({ enabled: true, by: null })
    expect(state.runIds).toBeUndefined()
    expect(notes).toEqual([])
  })

  it("counts only failures after the newest stopped Run, then switches off once they reach the limit", () => {
    const { state, check } = setup([end("a", "failed", 1), end("s", "stopped", 2), end("b", "failed", 3), end("c", "failed", 4)])
    check(2)

    expect(state).toMatchObject({ enabled: false, runIds: ["c", "b"] })
  })

  it.each(["waiting", "running"])("passes over a %s Run in the runs table, as it hasn't ended, and counts the failures either side", status => {
    const db = openDb(":memory:")
    const add = (id: string, state: string, finishedAt: string | null) =>
      db.insert(schema.runs).values({ id, startedSeq: 0, flowId: "f", flowVersion: 1, status: state, startedAt: "2026-01-01T00:00:00.000Z", finishedAt }).run()
    add("a", "failed", "2026-01-01T00:01:00.000Z")
    add("b", status, null)
    add("c", "failed", "2026-01-01T00:03:00.000Z")
    const switches = new FlowSwitch(db)
    checkFailures({ flowId: "f", policy: 2, switches, ends: (flowId, query) => recentEnds(db, flowId, query) })

    expect(switches.state("f")).toMatchObject({ enabled: false, runIds: ["c", "a"] })
  })

  it("orders by end time, not start", () => {
    // c started first but ended last, after a success, so only one failure is newest.
    const { state, check } = setup([end("a", "failed", 1), end("b", "succeeded", 2), end("c", "failed", 3)])
    check(2)

    expect(state.enabled).toBe(true)
  })

  it("ignores Runs that ended before the switch was last turned on", () => {
    const { state, check } = setup([end("a", "failed", 1), end("b", "failed", 3)], { at: "2026-01-01T00:02:00.000Z" })
    check(2)

    expect(state.enabled).toBe(true)
  })

  it("takes the Flow's policy over fl0.yaml's default", () => {
    const runs = [end("a", "failed", 1), end("b", "failed", 2)]
    const yaml = setup(runs)
    yaml.check(undefined, 2)
    const policy = setup(runs)
    policy.check(3, 2)

    expect(yaml.state.enabled).toBe(false)
    expect(policy.state.enabled).toBe(true)
  })

  it("does nothing with no limit set, or once the Flow is off", () => {
    const none = setup([end("a", "failed", 1), end("b", "failed", 2)])
    none.check()
    expect(none.state.enabled).toBe(true)

    const off = setup([end("a", "failed", 1)])
    off.state.enabled = false
    off.state.by = "alice"
    off.check(1)
    expect(off.state.by).toBe("alice")
  })
})
