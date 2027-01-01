import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createClient, createTools } from "@fl0/claude-plugin"
import { FlowVersions, SqliteEventLog, openDb } from "@fl0/db"
import { Engine, HumanExecutor, SharedFolder, basicExecutors, channelRegistry } from "@fl0/engine"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"
import { HumanWaits, flowLoader } from "./waiting.ts"

const ask = {
  id: "ask-flow",
  name: "Ask",
  version: 1,
  policy: { budgetUsd: 1 },
  nodes: [
    { type: "trigger", id: "start", label: "Go", source: "manual", x: 0, y: 0 },
    { type: "human", id: "ask", label: "Ask", channel: "ui", question: "Ship it?", options: { kind: "choice", choices: ["ship", "hold"] }, timeoutMin: 30, x: 200, y: 0 },
    { type: "end", id: "done", label: "Done", x: 400, y: 0 },
  ],
  edges: [
    { id: "start-ask", from: { node: "start", port: "out" }, to: { node: "ask", port: "in" } },
    { id: "ask-done", from: { node: "ask", port: "answered" }, to: { node: "done", port: "in" } },
  ],
}

describe("the Claude Code plugin against the fl0 API", () => {
  const waits: HumanWaits[] = []
  afterEach(() => Promise.all(waits.splice(0).map(w => w.close())))

  // The plugin's tools as a Claude Code session calls them, with the real API as their fetch.
  const session = async () => {
    const dir = mkdtempSync(join(tmpdir(), "fl0-plugin-"))
    writeFileSync(join(dir, "ask-flow.json"), JSON.stringify(ask))
    const channels = channelRegistry()
    const log = new SqliteEventLog(openDb(join(dir, "db/fl0.db")))
    const engine = new Engine({ log, executors: { ...basicExecutors, human: new HumanExecutor(channels) }, workspaces: new SharedFolder(dir), channels })
    const flows = new FlowFolder(dir, () => [])
    const versions = new FlowVersions(openDb(":memory:"))
    const human = new HumanWaits({ engine, log, load: flowLoader(versions, flows) })
    waits.push(human)
    const app = createApp({ flows, versions, skills: () => [], channels, runs: { engine, log, waits: human, pinning: () => ({ ownRepo: false, unpinned: false }) } })

    const tools = createTools(createClient({ baseUrl: "http://fl0", fetch: async (url, init) => app.request(url, init) }), { up: async () => "", down: async () => "" })

    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await tools.find(t => t.name === name)!.handler(args)
      const text = result.content[0]!.text

      return { isError: result.isError === true, text, json: () => JSON.parse(text) }
    }

    return { call, app }
  }

  it("starts a run, follows it to its question, answers it and sees it finish", async () => {
    const { call } = await session()

    expect((await call("list_flows")).json()).toEqual([{ id: "ask-flow", ok: true, name: "Ask", enabled: true, kind: "flow", kindless: true, version: 1 }])

    const { runId } = (await call("start_run", { flowId: "ask-flow" })).json()
    await vi.waitFor(async () => expect((await call("get_run", { runId })).json().status).toBe("waiting"))
    const waiting = (await call("get_run", { runId })).json()
    expect(waiting.waiting).toMatchObject([{ nodeId: "ask", question: "Ship it?", options: { kind: "choice", choices: ["ship", "hold"] } }])
    expect((await call("get_run")).json().runs).toMatchObject([{ id: runId, status: "waiting" }])

    expect((await call("answer", { runId, nodeId: "ask", answer: "ship" })).json()).toEqual({ runId })
    await vi.waitFor(async () => expect((await call("get_run", { runId })).json()).toMatchObject({ status: "succeeded", waiting: [] }))
    const finished = (await call("get_run", { runId })).json()
    expect(finished.recent.find((e: { kind: string }) => e.kind === "node.answered")).toMatchObject({ nodeId: "ask", answer: "ship", channel: "ui", by: "claude-code" })
  })

  it("passes the API's refusals on in its own words", async () => {
    const { call } = await session()

    expect(await call("start_run", { flowId: "nope" })).toMatchObject({ isError: true, text: 'no flow "nope"' })

    const { runId } = (await call("start_run", { flowId: "ask-flow" })).json()
    await vi.waitFor(async () => expect((await call("get_run", { runId })).json().status).toBe("waiting"))
    expect(await call("answer", { runId, nodeId: "ask", answer: "maybe" })).toMatchObject({ isError: true, text: "the answer must be one of: ship, hold" })
    expect(await call("answer", { runId, nodeId: "done", answer: "ship" })).toMatchObject({ isError: true, text: "done is not waiting for an answer" })
  })

  it("saves a Flow, and gives back the issues of one that isn't valid", async () => {
    const { call } = await session()

    expect((await call("save_flow", { flow: { ...ask, name: "Ask again" } })).json()).toEqual({ id: "ask-flow", ok: true, version: 2 })

    const invalid = await call("save_flow", { flow: { ...ask, version: 2, edges: [...ask.edges, { id: "ask-nowhere", from: { node: "ask", port: "answered" }, to: { node: "nowhere", port: "in" } }] } })
    expect(invalid.isError).toBe(true)
    expect(invalid.text).toMatch(/^not a valid flow\n- edges/)
  })

  it("saves the draw-flow skill's example as a new Flow, which then opens", async () => {
    const { call, app } = await session()
    const skill = readFileSync(fileURLToPath(new URL("../../claude-plugin/skills/draw-flow/SKILL.md", import.meta.url)), "utf8")
    const example = JSON.parse(/^```json\n([\s\S]*?)^```/m.exec(skill)![1]!) as { id: string }

    expect((await call("save_flow", { flow: example })).json()).toEqual({ id: example.id, ok: true, version: 1 })

    // The canvas opens a Flow by reading it from here.
    const opened = await app.request(`/api/flows/${example.id}`)
    expect(await opened.json()).toMatchObject({ id: example.id, ok: true, flow: { version: 1 } })
    expect((await call("list_flows")).json()).toContainEqual(expect.objectContaining({ id: example.id, ok: true }))
  })
})
