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

describe("api.runs and api.run", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("lists Runs, and reads one Run by its URL-encoded id", async () => {
    const fetch = answer(200, [])

    expect(await api.runs()).toEqual([])
    await api.run("a/b c")
    expect(fetch.mock.calls.map(c => (c as unknown[])[0])).toEqual(["/api/runs", "/api/runs/a%2Fb%20c"])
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
