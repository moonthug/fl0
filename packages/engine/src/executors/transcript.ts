import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import type { NodeLogEntry } from "../executor.ts"

// Long tool inputs and results are cut, so a log stays readable and the event log small.
export const MAX_ENTRY_CHARS = 2000

type Block = { type: string; text?: string; name?: string; id?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean }

// Turns Agent SDK messages into log entries, naming each tool result after the call it answers.
export class Transcript {
  private readonly tools = new Map<string, string>()

  entries(message: SDKMessage): NodeLogEntry[] {
    if (message.type !== "assistant" && message.type !== "user") return []

    const content = (message.message as { content?: unknown }).content
    if (!Array.isArray(content)) return []

    return (content as Block[]).flatMap(block => this.entry(block))
  }

  private entry(block: Block): NodeLogEntry[] {
    if (block.type === "text" && block.text?.trim()) return [{ kind: "text", text: cut(block.text) }]
    if (block.type === "tool_use" && block.name) {
      if (block.id) this.tools.set(block.id, block.name)

      return [{ kind: "tool", ...(block.id ? { id: block.id } : {}), tool: block.name, input: cut(JSON.stringify(block.input ?? {})) }]
    }
    if (block.type === "tool_result") {
      const tool = block.tool_use_id ? this.tools.get(block.tool_use_id) : undefined

      return [{ kind: "tool-result", ...(block.tool_use_id ? { id: block.tool_use_id } : {}), ...(tool ? { tool } : {}), text: cut(resultText(block.content)), ...(block.is_error ? { error: true } : {}) }]
    }

    return []
  }
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""

  return content.map(c => (c && typeof c === "object" && "text" in c ? String(c.text) : "")).filter(Boolean).join("\n")
}

export function cut(text: string): string {
  return text.length > MAX_ENTRY_CHARS ? `${text.slice(0, MAX_ENTRY_CHARS)}… (${text.length - MAX_ENTRY_CHARS} more)` : text
}
