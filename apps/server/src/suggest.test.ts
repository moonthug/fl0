import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { FlowVersions, openDb } from "@fl0/db"
import type { SuggestContext } from "@fl0/graph"
import { describe, expect, it, vi } from "vitest"
import { createApp } from "./app.ts"
import { FlowFolder } from "./flows.ts"
import { SuggestError, claudeSuggest, parseSuggestion, systemPrompt, userPrompt, type SuggestFn } from "./suggest.ts"

const context: SuggestContext = {
  flow: { name: "Ticket to PR" },
  node: { id: "build", type: "agent", label: "Build", settings: { tools: ["Read", "Edit"], output: { type: "object" } } },
  upstream: [
    { id: "start", type: "trigger", label: "Start", output: { type: "object", properties: { issue: { type: "object" } } } },
    { id: "plan", type: "agent", label: "Plan", output: { type: "object", properties: { summary: { type: "string" } } } },
  ],
  trigger: { type: "object", properties: { issue: { type: "object" } } },
}

const request = { field: { type: "agent", key: "prompt" }, instruction: "build the planned change", model: "claude-haiku-5-5", value: "", context }

function appWith(suggest?: SuggestFn) {
  const flows = new FlowFolder(mkdtempSync(join(tmpdir(), "fl0-suggest-")), () => [])

  return createApp({ flows, versions: new FlowVersions(openDb(":memory:")), skills: () => [], suggest })
}

const post = (app: ReturnType<typeof createApp>, body: unknown) =>
  app.request("/api/suggest", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } })

describe("POST /api/suggest", () => {
  it("asks Claude with the field's rules and the Flow around it, and answers with the suggestion", async () => {
    const suggest = vi.fn<SuggestFn>(async () => "Build {{nodes.plan.output.summary}} for {{trigger.issue.key}}.")
    const res = await post(appWith(suggest), request)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ suggestion: "Build {{nodes.plan.output.summary}} for {{trigger.issue.key}}." })
    const call = suggest.mock.calls[0]![0]
    expect(call.model).toBe("claude-haiku-5-5")
    expect(call.system).toContain("agent node")
    expect(call.prompt).toContain("build the planned change")
    expect(call.prompt).toContain("\"id\":\"plan\"")
  })

  it("returns a command as an array of strings", async () => {
    const res = await post(appWith(async () => "[\"sh\", \"-c\", \"make test\"]"), { ...request, field: { type: "script", key: "cmd" }, value: [] })

    expect(await res.json()).toEqual({ suggestion: ["sh", "-c", "make test"] })
  })

  it("refuses a command answer that isn't a JSON array of strings", async () => {
    for (const answer of ["make test", "{\"cmd\": \"make\"}", "[1, 2]", "[]"]) {
      const res = await post(appWith(async () => answer), { ...request, field: { type: "gate", key: "cmd" } })
      expect(res.status).toBe(502)
      expect((await res.json() as { error: string }).error).toMatch(/JSON array of strings; try again/)
    }
  })

  it("answers 400 with an error for a body that isn't JSON or doesn't fit", async () => {
    const suggest = vi.fn<SuggestFn>()
    const app = appWith(suggest)

    const notJson = await post(app, "{nope")
    expect(notJson.status).toBe(400)
    expect(await notJson.json()).toEqual({ error: "the body is not JSON" })

    const noContext = await post(app, { ...request, context: undefined })
    expect(noContext.status).toBe(400)
    expect((await noContext.json() as { error: string }).error).toMatch(/^context/)

    const wrongField = await post(app, { ...request, field: { type: "store", key: "op" } })
    expect(wrongField.status).toBe(400)
    expect(suggest).not.toHaveBeenCalled()
  })

  it("refuses a model that isn't on the list", async () => {
    const res = await post(appWith(vi.fn()), { ...request, model: "claude-2" })

    expect(res.status).toBe(400)
    expect((await res.json() as { error: string }).error).toMatch(/model must be one of .*claude-sonnet-5-5/)
  })

  it("answers 502 with Claude's failure in plain words", async () => {
    const res = await post(appWith(async () => { throw new SuggestError("Claude couldn't be reached: not logged in") }), request)

    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: "Claude couldn't be reached: not logged in" })
  })

  it("doesn't pass on an unexpected error's message", async () => {
    const res = await post(appWith(async () => { throw new Error("token sk-secret leaked") }), request)

    expect(await res.json()).toEqual({ error: "Claude couldn't be reached" })
  })

  it("answers 503 when the server has no way to Claude", async () => {
    expect((await post(appWith(), request)).status).toBe(503)
  })
})

describe("prompts", () => {
  it("states each field kind's own rules", () => {
    expect(systemPrompt("command")).toMatch(/WITHOUT a shell/)
    expect(systemPrompt("command")).toMatch(/\$0.*\$1/)
    expect(systemPrompt("command")).toMatch(/JSON array of strings/)
    expect(systemPrompt("script")).toMatch(/its own argument, never as code/)
    expect(systemPrompt("expression")).toMatch(/JSONata, not `\{\{…\}\}` templates/)
    expect(systemPrompt("expression")).toContain("edges.<id>.traversals")
    expect(systemPrompt("question")).toMatch(/picking one, or filling the form in/)
    expect(systemPrompt("prompt")).toMatch(/Only the nodes listed under "Upstream nodes"/)
  })

  it("asks to improve the current value when there is one, and to write it from scratch otherwise", () => {
    expect(userPrompt({ ...request, value: "Do it" })).toMatch(/Improve the current value, as asked: build the planned change/)
    expect(userPrompt({ ...request, instruction: "", value: "Do it" })).toMatch(/Improve the current value\.$/)
    expect(userPrompt(request)).toMatch(/Current value: \(empty\)[\s\S]*Write it from scratch: build the planned change/)
  })
})

describe("parseSuggestion", () => {
  it("drops a code fence around the value", () => {
    expect(parseSuggestion("prompt", "```\nDo {{trigger.issue.key}}\n```", context)).toEqual({ ok: true, value: "Do {{trigger.issue.key}}" })
    expect(parseSuggestion("command", "```json\n[\"make\"]\n```", context)).toEqual({ ok: true, value: ["make"] })
  })

  it("turns away a template that reads a node which isn't upstream", () => {
    expect(parseSuggestion("prompt", "Use {{nodes.later.output.x}}", context)).toMatchObject({ ok: false, error: expect.stringMatching(/nodes\.later\.output\.x/) })
    expect(parseSuggestion("command", "[\"echo\", \"{{nodes.ghost.output}}\"]", context)).toMatchObject({ ok: false })
    expect(parseSuggestion("question", "Ship {{run.branch}}?", context)).toEqual({ ok: true, value: "Ship {{run.branch}}?" })
    expect(parseSuggestion("script", "git push origin {{run.branch}}", context)).toEqual({ ok: true, value: "git push origin {{run.branch}}" })
    expect(parseSuggestion("script", "echo {{nodes.ghost.output}}", context)).toMatchObject({ ok: false })
  })
})

describe("claudeSuggest", () => {
  const result = (fields: Record<string, unknown>) => ({ type: "result", subtype: "success", is_error: false, result: "", ...fields }) as unknown as SDKMessage
  const call = { system: "rules", prompt: "ask", model: "claude-haiku-5-5", signal: new AbortController().signal }

  it("asks once, with no tools, no settings and a small budget", async () => {
    let options: Options | undefined
    const suggest = claudeSuggest(async function* (params) {
      options = params.options
      yield result({ result: "an answer" })
    })

    expect(await suggest(call)).toBe("an answer")
    expect(options).toMatchObject({ model: "claude-haiku-5-5", systemPrompt: "rules", tools: [], allowedTools: [], maxTurns: 1, settingSources: [], persistSession: false })
    expect(options!.maxBudgetUsd).toBeLessThanOrEqual(0.25)
  })

  it("reports an API error, such as a missing login, as Claude's failure", async () => {
    const suggest = claudeSuggest(async function* () {
      yield result({ is_error: true, result: "Not logged in · Please run /login" })
    })

    await expect(suggest(call)).rejects.toThrow(/Claude couldn't answer: Not logged in/)
  })

  it("stops after its timeout", async () => {
    const suggest = claudeSuggest(async function* (params) {
      await new Promise((_, reject) => params.options!.abortController!.signal.addEventListener("abort", () => reject(new Error("aborted"))))
    }, 10)

    await expect(suggest(call)).rejects.toThrow(/took longer than/)
  })
})
