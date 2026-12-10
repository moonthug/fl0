import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { describe, expect, it } from "vitest"
import { MAX_ENTRY_CHARS, Transcript } from "./transcript.ts"

const assistant = (...content: unknown[]) => ({ type: "assistant", message: { content } }) as SDKMessage
const user = (...content: unknown[]) => ({ type: "user", message: { content } }) as SDKMessage

describe("Transcript", () => {
  it("logs agent text and tool calls, and names each result after its call", () => {
    const transcript = new Transcript()
    const entries = [
      ...transcript.entries(assistant({ type: "text", text: "Reading it." }, { type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.ts" } })),
      ...transcript.entries(user({ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "export {}" }] })),
      ...transcript.entries(user({ type: "tool_result", tool_use_id: "t9", content: "denied", is_error: true })),
    ]

    expect(entries).toEqual([
      { kind: "text", text: "Reading it." },
      { kind: "tool", tool: "Read", input: '{"file_path":"a.ts"}' },
      { kind: "tool-result", tool: "Read", text: "export {}" },
      { kind: "tool-result", text: "denied", error: true },
    ])
  })

  it("skips system and result messages, and blank text", () => {
    const transcript = new Transcript()

    expect(transcript.entries({ type: "system", subtype: "init" } as SDKMessage)).toEqual([])
    expect(transcript.entries({ type: "result", subtype: "success" } as SDKMessage)).toEqual([])
    expect(transcript.entries(assistant({ type: "text", text: "  " }, { type: "thinking", thinking: "hm" }))).toEqual([])
  })

  it("cuts long entries and says how much was left out", () => {
    const [entry] = new Transcript().entries(assistant({ type: "text", text: "x".repeat(MAX_ENTRY_CHARS + 50) }))

    expect(entry).toEqual({ kind: "text", text: `${"x".repeat(MAX_ENTRY_CHARS)}… (50 more)` })
  })
})
