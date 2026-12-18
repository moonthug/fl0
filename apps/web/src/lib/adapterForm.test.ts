import { describe, expect, it } from "vitest"
import type { FlowNode, OutputCatalog } from "@fl0/graph"
import { adapterKeys, adapterPatch, adaptersWith, choicesFor, inputSchemaOf, isCustom, keyKind, namesOf, unknownKeys, writeKey } from "./adapterForm.ts"
import { CLAUDE_MODELS } from "./schemaForm.ts"

const catalog: OutputCatalog = {
  github: {
    ops: { comment: {}, push: {} },
    triggers: { "pr.comment": {}, "main.pushed": {} },
    triggerConfigs: { "pr.comment": { type: "object", properties: { repo: { type: "string" } } } },
    opInputs: { comment: { type: "object", properties: { body: { type: "string" } } } },
  },
  rocketchat: { ops: { reply: {} }, triggers: {} },
  quiet: { ops: {}, triggers: {} },
}

const trigger = (over: object = {}) => ({ id: "t", label: "T", x: 0, y: 0, join: "any", type: "trigger", source: "adapter", config: {}, ...over }) as FlowNode
const store = (over: object = {}) => ({ id: "s", label: "S", x: 0, y: 0, join: "any", type: "store", adapter: "github", op: "comment", args: {}, ...over }) as FlowNode

describe("keyKind", () => {
  it("reads an enum, including one split across anyOf", () => {
    expect(keyKind({ type: "string", enum: ["squash", "merge"] })).toEqual({ kind: "enum", options: ["squash", "merge"] })
    expect(keyKind({ anyOf: [{ enum: ["a"] }, { enum: ["b", "a"] }] })).toEqual({ kind: "enum", options: ["a", "b"] })
  })

  it("reads a boolean however a string-valued flag spells it", () => {
    expect(keyKind({ type: "boolean" })).toEqual({ kind: "boolean" })
    expect(keyKind({ type: ["boolean", "string"] })).toEqual({ kind: "boolean" })
    expect(keyKind({ anyOf: [{ type: "boolean" }, { type: "string", enum: ["true", "false"] }] })).toEqual({ kind: "boolean" })
    expect(keyKind({ anyOf: [{ type: "boolean" }, { type: "string" }] })).toEqual({ kind: "boolean" })
  })

  it("leaves anything else as text", () => {
    expect(keyKind({ type: "string" })).toEqual({ kind: "text" })
    expect(keyKind({ type: "integer" })).toEqual({ kind: "text" })
    expect(keyKind({ anyOf: [{ type: "array", items: { enum: ["A"] } }, { type: "string" }] })).toEqual({ kind: "text" })
    expect(keyKind({ anyOf: [{ type: "boolean" }, { type: "string", enum: ["yes", "no"] }] })).toEqual({ kind: "text" })
  })
})

describe("adapterKeys", () => {
  it("gives each property its kind, whether it is required and its description", () => {
    const keys = adapterKeys({
      type: "object",
      properties: { repo: { type: "string", description: "owner/name" }, draft: { type: "boolean" } },
      required: ["repo"],
    })
    expect(keys).toEqual([
      { key: "repo", optional: false, description: "owner/name", kind: "text" },
      { key: "draft", optional: true, description: undefined, kind: "boolean" },
    ])
    expect(adapterKeys({})).toEqual([])
  })
})

describe("writeKey and unknownKeys", () => {
  it("sets a key and takes out one left unset or empty", () => {
    expect(writeKey({ a: "1" }, "b", "2")).toEqual({ a: "1", b: "2" })
    expect(writeKey({ a: "1", b: "2" }, "b", "")).toEqual({ a: "1" })
    expect(writeKey({ a: "1" }, "a", undefined)).toEqual({})
  })

  it("names stored keys the schema doesn't know", () => {
    expect(unknownKeys({ repo: "x", old: "y" }, adapterKeys({ properties: { repo: {} } }))).toEqual(["old"])
  })
})

describe("the catalog's choices", () => {
  it("offers adapters that have triggers, or ops, and their names", () => {
    expect(adaptersWith(catalog, "triggers")).toEqual(["github"])
    expect(adaptersWith(catalog, "ops")).toEqual(["github", "rocketchat"])
    expect(namesOf(catalog, "github", "triggers")).toEqual(["pr.comment", "main.pushed"])
    expect(namesOf(catalog, "nope", "ops")).toEqual([])
    expect(namesOf(catalog, undefined, "ops")).toEqual([])
  })

  it("finds what a trigger's config or an op's args take", () => {
    expect(inputSchemaOf(catalog, "github", "pr.comment", "triggers")).toMatchObject({ properties: { repo: {} } })
    expect(inputSchemaOf(catalog, "github", "comment", "ops")).toMatchObject({ properties: { body: {} } })
    expect(inputSchemaOf(catalog, "github", "push", "ops")).toBeUndefined()
    expect(inputSchemaOf(undefined, "github", "comment", "ops")).toBeUndefined()
  })

  it("makes a node's adapter, event, op and subflow keys selects, but only once there is a catalog", () => {
    expect(choicesFor(trigger({ adapter: "github" }), "event", catalog, [])).toEqual(["pr.comment", "main.pushed"])
    expect(choicesFor(store(), "adapter", catalog, [])).toEqual(["github", "rocketchat"])
    expect(choicesFor(store(), "op", catalog, [])).toEqual(["comment", "push"])
    expect(choicesFor(store(), "op", undefined, [])).toBeUndefined()
    expect(choicesFor(store(), "op", {}, [])).toBeUndefined()
    expect(choicesFor(trigger(), "cron", catalog, [])).toBeUndefined()
    expect(choicesFor({ id: "f", label: "F", x: 0, y: 0, join: "any", type: "subflow", flow: "x" } as FlowNode, "flow", undefined, ["a", "b"])).toEqual(["a", "b"])
  })

  it("clears an event or op the new adapter doesn't have", () => {
    expect(adapterPatch(trigger({ adapter: "github", event: "pr.comment" }), "rocketchat", catalog)).toEqual({ adapter: "rocketchat", event: undefined })
    expect(adapterPatch(trigger({ adapter: "rocketchat", event: "pr.comment" }), "github", catalog)).toEqual({ adapter: "github" })
    expect(adapterPatch(store(), "rocketchat", catalog)).toEqual({ adapter: "rocketchat", op: "" })
    expect(adapterPatch(store({ adapter: "rocketchat", op: "push" }), "github", catalog)).toEqual({ adapter: "github" })
    expect(adapterPatch(store(), "rocketchat", undefined)).toEqual({ adapter: "rocketchat" })
  })
})

describe("isCustom", () => {
  it("calls a model custom when it is set and not one of the list", () => {
    expect(isCustom("", CLAUDE_MODELS)).toBe(false)
    expect(isCustom("claude-opus-5-5", CLAUDE_MODELS)).toBe(false)
    expect(isCustom("{{trigger.model}}", CLAUDE_MODELS)).toBe(true)
    expect(isCustom("claude-3-old", CLAUDE_MODELS)).toBe(true)
  })
})
