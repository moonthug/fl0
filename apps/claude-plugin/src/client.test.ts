import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { ApiError, baseUrlFrom, createClient, type Fetch } from "./client.ts"

type Call = { url: string; method: string; body?: string }

// A fetch that records each call and answers with the given status and JSON.
const stub = (status = 200, json: unknown = {}) => {
  const calls: Call[] = []
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", ...(typeof init?.body === "string" && { body: init.body }) })

    return new Response(JSON.stringify(json), { status })
  }

  return { calls, fetch }
}

const failure = async (run: Promise<unknown>): Promise<ApiError> => {
  const error = await run.then(() => undefined, e => e)
  expect(error).toBeInstanceOf(ApiError)

  return error
}

describe("the fl0 API client", () => {
  it("lists the Flows", async () => {
    const { calls, fetch } = stub(200, [{ id: "a", ok: true, name: "A" }])

    expect(await createClient({ baseUrl: "http://fl0", fetch }).listFlows()).toEqual([{ id: "a", ok: true, name: "A" }])
    expect(calls).toEqual([{ url: "http://fl0/api/flows", method: "GET" }])
  })

  it("starts a Run with its trigger as the body", async () => {
    const { calls, fetch } = stub(202, { runId: "r1" })

    expect(await createClient({ baseUrl: "http://fl0", fetch }).startRun("ship it", { ticket: "FL0-1" })).toEqual({ runId: "r1" })
    expect(calls).toEqual([{ url: "http://fl0/api/flows/ship%20it/runs", method: "POST", body: '{"trigger":{"ticket":"FL0-1"}}' }])
  })

  it("starts a Run with an empty trigger when there is none", async () => {
    const { calls, fetch } = stub(202, { runId: "r1" })

    await createClient({ baseUrl: "http://fl0", fetch }).startRun("a")

    expect(calls).toEqual([{ url: "http://fl0/api/flows/a/runs", method: "POST", body: '{"trigger":{}}' }])
  })

  it("reads one Run and lists the newest page of them", async () => {
    const { calls, fetch } = stub(200, { id: "r1", items: [{ id: "r1" }] })
    const client = createClient({ baseUrl: "http://fl0", fetch })

    expect(await client.getRun("r1")).toMatchObject({ id: "r1" })
    expect(await client.listRuns(10)).toEqual([{ id: "r1" }])

    expect(calls).toEqual([{ url: "http://fl0/api/runs/r1", method: "GET" }, { url: "http://fl0/api/runs?limit=10", method: "GET" }])
  })

  it("answers a waiting Node, saying who did when told", async () => {
    const { calls, fetch } = stub(202, { runId: "r1" })
    const client = createClient({ baseUrl: "http://fl0", fetch })

    await client.answer("r1", "ask", "yes")
    await client.answer("r1", "ask", { env: "prod" }, "claude-code")

    expect(calls.map(c => c.url)).toEqual(["http://fl0/api/runs/r1/answer", "http://fl0/api/runs/r1/answer"])
    expect(calls.map(c => c.method)).toEqual(["POST", "POST"])
    expect(calls.map(c => JSON.parse(c.body!))).toEqual([{ nodeId: "ask", answer: "yes" }, { nodeId: "ask", answer: { env: "prod" }, by: "claude-code" }])
  })

  it("saves a Flow under its id", async () => {
    const flow = { id: "a", version: 1 }
    const { calls, fetch } = stub(200, { id: "a", ok: true, flow })

    expect(await createClient({ baseUrl: "http://fl0", fetch }).saveFlow("a", flow)).toEqual({ id: "a", ok: true, flow })
    expect(calls).toEqual([{ url: "http://fl0/api/flows/a", method: "PUT", body: JSON.stringify(flow) }])
  })

  it("turns a 404 into an error with the API's text", async () => {
    const error = await failure(createClient({ baseUrl: "http://fl0", fetch: stub(404, { error: 'no flow "a"' }).fetch }).startRun("a"))

    expect(error.message).toBe('no flow "a"')
    expect(error.status).toBe(404)
  })

  it("turns a 409 into an error with the API's text", async () => {
    const error = await failure(createClient({ baseUrl: "http://fl0", fetch: stub(409, { error: "ask is not waiting for an answer" }).fetch }).answer("r1", "ask", "yes"))

    expect(error.message).toBe("ask is not waiting for an answer")
  })

  it("carries a 422's issues", async () => {
    const issues = [{ path: "nodes.0.id", message: "must be unique" }]
    const error = await failure(createClient({ baseUrl: "http://fl0", fetch: stub(422, { ok: false, error: "not a valid flow", issues }).fetch }).saveFlow("a", {}))

    expect(error.message).toBe("not a valid flow")
    expect(error.issues).toEqual(issues)
  })

  it("names the status when an error has no JSON body", async () => {
    const fetch: Fetch = async () => new Response("<html>bad gateway</html>", { status: 502 })

    expect((await failure(createClient({ baseUrl: "http://fl0", fetch }).listFlows())).message).toBe("the fl0 API answered 502")
  })

  it("says there is no fl0 server when the connection is refused", async () => {
    const fetch: Fetch = async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) })
    }

    const error = await failure(createClient({ baseUrl: "http://localhost:4317", fetch }).listFlows())

    expect(error.message).toBe("no fl0 server at http://localhost:4317; start it with /fl0 up")
  })

  describe("finding the server", () => {
    const folder = (instance?: object) => {
      const dir = mkdtempSync(join(tmpdir(), "fl0-client-"))
      mkdirSync(join(dir, ".fl0"))
      if (instance) writeFileSync(join(dir, ".fl0/server.json"), JSON.stringify(instance))

      return dir
    }
    const up = { apiUrl: "http://localhost:5001", pids: [1] }

    it("uses the one started for the session's folder, unless FL0_URL names another", () => {
      const dir = folder(up)

      expect(baseUrlFrom({ CLAUDE_PROJECT_DIR: dir, FL0_URL: "" })).toBe("http://localhost:5001")
      expect(baseUrlFrom({ CLAUDE_PROJECT_DIR: dir, FL0_URL: "http://fl0.test:9000/" })).toBe("http://fl0.test:9000")
    })

    it.each([["was never started", undefined], ["was stopped", { ...up, pids: [] }]])("says to run /fl0 up when it %s, rather than use another folder's", (_why, instance) => {
      const dir = folder(instance)

      expect(() => baseUrlFrom({ CLAUDE_PROJECT_DIR: dir })).toThrow(`fl0 isn't running for ${dir}; start it with /fl0 up`)
    })
  })
})
