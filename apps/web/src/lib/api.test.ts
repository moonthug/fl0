import type { Flow } from "@fl0/graph"
import { afterEach, describe, expect, it, vi } from "vitest"
import { api, socketUrl } from "./api.ts"

const flow = { id: "demo", name: "Demo", version: 1 } as Flow

const answer = (status: number, body: unknown) => {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal("fetch", fetch)

  return fetch
}

describe("api.save", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("PUTs the draft to its flow and returns the version the server wrote", async () => {
    const fetch = answer(200, { id: "demo", ok: true, flow: { ...flow, version: 2 } })

    expect(await api.save(flow)).toEqual({ ok: true, flow: { ...flow, version: 2 } })
    expect(fetch).toHaveBeenCalledWith("/api/flows/demo", expect.objectContaining({ method: "PUT", body: JSON.stringify(flow) }))
  })

  it("passes on the issues of an invalid flow", async () => {
    answer(422, { ok: false, error: "not a valid flow", issues: [{ path: "nodes", message: "a flow needs at least one trigger" }] })

    expect(await api.save(flow)).toEqual({
      ok: false, status: 422, error: "not a valid flow", issues: [{ path: "nodes", message: "a flow needs at least one trigger" }],
    })
  })

  it("says why a stale save was refused", async () => {
    answer(409, { ok: false, error: "saved as version 2 since this draft was loaded", version: 2 })

    expect(await api.save(flow)).toMatchObject({ ok: false, status: 409, issues: [] })
  })
})

describe("api.answer", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("POSTs the answer to its run", async () => {
    const fetch = answer(202, { runId: "r1" })

    expect(await api.answer("r1", "ask", "yes")).toEqual({ ok: true })
    expect(fetch).toHaveBeenCalledWith("/api/runs/r1/answer", expect.objectContaining({ method: "POST", body: JSON.stringify({ nodeId: "ask", answer: "yes" }) }))
  })

  it("passes on why the server refused", async () => {
    answer(409, { error: "ask is not waiting for an answer" })

    expect(await api.answer("r1", "ask", "yes")).toEqual({ ok: false, error: "ask is not waiting for an answer" })
  })
})

describe("api.retry and api.start", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("POSTs a retry with the chosen values and returns the Run's id", async () => {
    const fetch = answer(202, { runId: "r1", from: "review", kept: 3 })

    expect(await api.retry("r1", { from: "review", budgetUsd: 20, nodes: { review: { maxAttempts: 4 } } })).toEqual({ ok: true, runId: "r1" })
    expect(fetch).toHaveBeenCalledWith("/api/runs/r1/retry", expect.objectContaining({ method: "POST", body: JSON.stringify({ from: "review", budgetUsd: 20, nodes: { review: { maxAttempts: 4 } } }) }))
  })

  it("passes on a refusal in the server's own words", async () => {
    answer(409, { error: "run r1: the worktree is gone" })

    expect(await api.retry("r1", {})).toEqual({ ok: false, error: "run r1: the worktree is gone" })
  })

  it("starts a Run with its trigger and limits, and returns its id", async () => {
    const fetch = answer(202, { runId: "r9" })

    expect(await api.start("demo", { trigger: { key: "PROJ-1" }, limits: { budgetUsd: 5 } })).toEqual({ ok: true, runId: "r9" })
    expect(fetch).toHaveBeenCalledWith("/api/flows/demo/runs", expect.objectContaining({ method: "POST", body: JSON.stringify({ trigger: { key: "PROJ-1" }, limits: { budgetUsd: 5 } }) }))
  })
})

describe("api.stop", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("POSTs to the Run's stop with no name, and says whether its owner was asked", async () => {
    const fetch = answer(202, { runId: "a/b", asked: true, owner: "watch:1:x" })

    expect(await api.stop("a/b")).toEqual({ ok: true, asked: true, owner: "watch:1:x" })
    expect(fetch).toHaveBeenCalledWith("/api/runs/a%2Fb/stop", { method: "POST" })
  })

  it("takes a Run recorded as stopped as done", async () => {
    answer(200, { runId: "r1", status: "stopped" })

    expect(await api.stop("r1")).toEqual({ ok: true, asked: false })
  })

  it("gives the status a Run had already finished with", async () => {
    answer(409, { error: "run r1 already succeeded", status: "succeeded" })

    expect(await api.stop("r1")).toEqual({ ok: false, finished: "succeeded" })
  })

  it("passes on why the server refused", async () => {
    answer(404, { error: "not found" })

    expect(await api.stop("r1")).toEqual({ ok: false, error: "not found" })
  })
})

describe("api.flowQueue", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("reads a Flow's queue by its URL-encoded id, and passes on a board's error as an answer", async () => {
    const queue = { ready: [{ key: "PROJ-16", title: "One", stacksOn: { key: "PROJ-15", pr: 1 } }], skipped: [] }
    const fetch = answer(200, { queue })

    expect(await api.flowQueue("a b")).toEqual({ queue })
    expect((fetch.mock.calls[0] as unknown[])[0]).toBe("/api/flows/a%20b/queue")
    answer(200, { error: "itsaplan get_project failed (502)" })
    expect(await api.flowQueue("a")).toEqual({ error: "itsaplan get_project failed (502)" })
  })
})

describe("api.runs and api.run", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("lists a page of Runs, narrowed and from a cursor, and reads one Run by its URL-encoded id", async () => {
    const fetch = answer(200, { items: [], since: "s1" })

    expect(await api.runs()).toEqual({ items: [], since: "s1" })
    await api.runs({ flow: "bug-fix", status: ["running", "waiting"], limit: 10, cursor: "c1" })
    await api.runsSince("s1")
    await api.run("a/b c")
    expect(fetch.mock.calls.map(c => (c as unknown[])[0])).toEqual([
      "/api/runs",
      "/api/runs?flow=bug-fix&status=running%2Cwaiting&limit=10&cursor=c1",
      "/api/runs?since=s1",
      "/api/runs/a%2Fb%20c",
    ])
  })

  it("fails on a Run the server doesn't have", async () => {
    answer(404, { error: "not found" })

    await expect(api.run("nope")).rejects.toThrow(/404/)
  })
})

describe("socketUrl", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("opens the Run's socket on the page's host, secure when the page is", () => {
    vi.stubGlobal("location", { protocol: "https:", host: "fl0.test" })
    expect(socketUrl("r 1")).toBe("wss://fl0.test/ws/runs/r%201")
    vi.stubGlobal("location", { protocol: "http:", host: "localhost:5173" })
    expect(socketUrl("r1")).toBe("ws://localhost:5173/ws/runs/r1")
  })
})

describe("api.setLimits", () => {
  afterEach(() => vi.unstubAllGlobals())
  const limits = { runId: "r1", spentUsd: 11.2, budget: { usd: 30, flowUsd: 13, by: "sam", at: "2026-12-20T21:14:00Z" }, nodes: {} }

  it("POSTs the change to the Run's limits and returns what was applied", async () => {
    const fetch = answer(200, { runId: "r1", applied: true, limits })

    expect(await api.setLimits("r1", { budgetUsd: 30 })).toEqual({ kind: "applied", limits })
    expect(fetch).toHaveBeenCalledWith("/api/runs/r1/limits", expect.objectContaining({ method: "POST", body: JSON.stringify({ budgetUsd: 30 }) }))
  })

  it("POSTs a Node's limits under nodes", async () => {
    const fetch = answer(200, { runId: "r1", applied: true, limits })

    await api.setLimits("r1", { nodes: { build: { maxAttempts: 6 } } })
    expect(fetch).toHaveBeenCalledWith("/api/runs/r1/limits", expect.objectContaining({ body: JSON.stringify({ nodes: { build: { maxAttempts: 6 } } }) }))
  })

  it("says a 202 is queued for the process driving the Run", async () => {
    answer(202, { runId: "r1", queued: true, owner: "watch:1" })

    expect(await api.setLimits("r1", { budgetUsd: 30 })).toEqual({ kind: "queued" })
  })

  it("passes on the server's reason for a refusal", async () => {
    answer(400, { error: "a budget of $5 is below the $11.20 the Run has spent" })

    expect(await api.setLimits("r1", { budgetUsd: 5 })).toEqual({ kind: "refused", reason: "a budget of $5 is below the $11.20 the Run has spent" })
  })

  it("GETs the limits in force", async () => {
    const fetch = answer(200, limits)

    expect(await api.limits("a/b")).toEqual(limits)
    expect(fetch).toHaveBeenCalledWith("/api/runs/a%2Fb/limits")
  })
})
