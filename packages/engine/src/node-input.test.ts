import { Node, maskSecrets } from "@fl0/graph"
import { afterEach, describe, expect, it } from "vitest"
import type { TemplateData } from "./executor.ts"
import { nodeInput } from "./node-input.ts"

const at = { x: 0, y: 0 }
const parse = (node: Record<string, unknown>) => Node.parse({ label: node.id, ...at, ...node })
const data = (extra: Partial<TemplateData> = {}): TemplateData => ({ run: { id: "r1", branch: "fl0/proj-12" }, trigger: {}, nodes: { review: { output: { verdict: "needs tests" } } }, edges: {}, ...extra }) as TemplateData
const mask = (text: string) => maskSecrets(text)

describe("nodeInput", () => {
  it("fills in an agent's prompt and records each ref with its value", () => {
    const node = parse({ id: "build", type: "agent", prompt: "Review {{run.branch}}: {{ nodes.review.output.verdict }}", output: {} })

    expect(nodeInput(node, data(), mask, "shared")?.fields.prompt).toEqual({
      template: "Review {{run.branch}}: {{ nodes.review.output.verdict }}",
      value: "Review fl0/proj-12: needs tests",
      refs: [{ ref: "run.branch", value: "fl0/proj-12" }, { ref: "nodes.review.output.verdict", value: "needs tests" }],
    })
  })

  it("fills in a missing ref as empty", () => {
    const node = parse({ id: "build", type: "agent", prompt: "Fix {{nodes.gate.output.stderr}}", output: {} })

    expect(nodeInput(node, data(), mask, "shared")?.fields.prompt).toEqual({ template: "Fix {{nodes.gate.output.stderr}}", value: "Fix ", refs: [{ ref: "nodes.gate.output.stderr", value: "" }] })
  })

  it("makes a field of each command part, store arg and human question", () => {
    const script = nodeInput(parse({ id: "s", type: "script", cmd: ["git", "push", "{{run.branch}}"] }), data(), mask, "shared")!
    expect(Object.keys(script.fields)).toEqual(["cmd.0", "cmd.1", "cmd.2"])
    expect(script.fields["cmd.2"]!.value).toBe("fl0/proj-12")

    const store = nodeInput(parse({ id: "st", type: "store", adapter: "github", op: "comment", args: { body: "On {{run.branch}}" } }), data(), mask, "shared")!
    expect(store.fields["args.body"]!.value).toBe("On fl0/proj-12")

    const human = nodeInput(parse({ id: "h", type: "human", channels: [{ type: "ui" }], question: "Merge {{run.branch}}?", timeoutMin: 60 }), data(), mask, "shared")!
    expect(human.fields.question!.value).toBe("Merge fl0/proj-12?")
  })

  it("collects the agent's settings, leaving out those unset", () => {
    const node = parse({ id: "build", type: "agent", prompt: "go", output: {}, model: "claude-x", skills: ["tdd"], budgetUsd: 3, retry: { maxAttempts: 2, on: ["agent"] } })

    expect(nodeInput(node, data(), mask, "worktree")?.settings).toEqual({ model: "claude-x", tools: ["Read", "Edit", "Bash", "Skill"], skills: ["tdd"], budgetUsd: 3, maxTurns: 60, session: "fresh", maxAttempts: 2, workspace: "worktree" })
  })

  describe("env", () => {
    afterEach(() => {
      delete process.env.FL0_TEST_SENTINEL
    })

    it("holds names only, never values", () => {
      process.env.FL0_TEST_SENTINEL = "sentinel-value-9f3a"
      process.env.ZZ_SENTINEL_NAME = "sentinel-value-9f3a"
      const input = nodeInput(parse({ id: "s", type: "script", cmd: ["true"] }), data(), mask, "shared")!
      delete process.env.ZZ_SENTINEL_NAME

      expect(input.env).toContain("ZZ_SENTINEL_NAME")
      expect(input.env).toContain("FL0_RUN_ID")
      // The fl0's own FL0_* names aren't handed to a Node, so they aren't recorded either.
      expect(input.env).not.toContain("FL0_TEST_SENTINEL")
      expect(JSON.stringify(input)).not.toContain("sentinel-value-9f3a")
    })

    it("lists the names each kind of Node is given: the command's own for a script, the git config names for both", () => {
      const script = nodeInput(parse({ id: "s", type: "script", cmd: ["true"] }), data(), mask, "shared")!
      const agent = nodeInput(parse({ id: "a", type: "agent", prompt: "go", output: {} }), data(), mask, "shared")!

      expect(script.env).toEqual(expect.arrayContaining(["FL0_RUN_ID", "FORCE_COLOR", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]))
      expect(agent.env).toEqual(expect.arrayContaining(["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0"]))
      expect(agent.env).not.toContain("FL0_RUN_ID")
      expect(agent.env).not.toContain("FORCE_COLOR")
    })
  })

  it("makes a field of each of a Human's choices and form labels, and of a pick's whole template", () => {
    const human = (options: unknown) => nodeInput(parse({ id: "h", type: "human", channels: [{ type: "ui" }], question: "Which?", timeoutMin: 60, options }), data({ nodes: { list: { output: { names: ["a", "b"] } } } }), mask, "shared")!.fields

    expect(human({ kind: "choice", choices: ["Ship {{run.branch}}", "Hold"] })["options.choices.0"]!.value).toBe("Ship fl0/proj-12")
    expect(human({ kind: "pick", choices: "{{nodes.list.output.names}}" })["options.choices"]).toEqual({ template: "{{nodes.list.output.names}}", value: '["a","b"]', refs: [{ ref: "nodes.list.output.names", value: '["a","b"]' }] })
    const form = human({ kind: "form", fields: [{ name: "why", label: "Why {{run.branch}}?", choices: ["x"] }] })
    expect(form["options.fields.0.label"]!.value).toBe("Why fl0/proj-12?")
    expect(form["options.fields.0.choices.0"]!.value).toBe("x")
  })

  it("leaves a subflow's {{item}} and {{index}} as written when it runs once per item, since each child fills them in", () => {
    const node = parse({ id: "sub", type: "subflow", flow: "child", each: "nodes.list.output", input: { title: "{{item.title}} on {{run.branch}}" } })

    expect(nodeInput(node, data(), mask, "shared")!.fields["input.title"]).toEqual({ template: "{{item.title}} on {{run.branch}}", value: "{{item.title}} on fl0/proj-12", refs: [{ ref: "run.branch", value: "fl0/proj-12" }] })
  })

  it("masks a value under a secret's name, and one inside an object a ref names, though the masker doesn't know it", () => {
    const node = parse({ id: "build", type: "agent", prompt: "Log in with {{trigger.password}}; all: {{trigger}}", output: {} })
    const input = nodeInput(node, data({ trigger: { password: "plain-words-77" } }), mask, "shared")!

    expect(input.fields.prompt!.refs[0]).toEqual({ ref: "trigger.password", value: "****" })
    expect(JSON.stringify(input)).not.toContain("plain-words-77")
  })

  it("masks a secret in the data, and a value the masker is given, in value and refs", () => {
    const node = parse({ id: "build", type: "agent", prompt: "Use {{trigger.token}} and {{trigger.pass}}", output: {} })
    const secretMask = (text: string) => maskSecrets(text, ["hunter22"])
    const input = nodeInput(node, data({ trigger: { token: "ghp_abcdefghijklmnopqrstuvwxyz0123", pass: "hunter22" } }), secretMask, "shared")!

    expect(input.fields.prompt!.value).toBe("Use **** and ****")
    expect(input.fields.prompt!.refs.map(r => r.value)).toEqual(["****", "****"])
    expect(JSON.stringify(input)).not.toMatch(/ghp_abc|hunter22/)
  })
})
