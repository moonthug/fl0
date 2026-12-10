// Just enough markdown to read an agent's messages; React renders the parts, so no HTML is ever injected.
export type Span = { kind: "text" | "strong" | "em" | "code"; text: string }

export type Block =
  | { kind: "para"; spans: Span[] }
  | { kind: "heading"; spans: Span[] }
  | { kind: "list"; ordered: boolean; items: Span[][] }
  | { kind: "code"; text: string }

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|(?<!\w)__(.+?)__(?!\w)|\*(\S(?:.*?\S)?)\*|(?<!\w)_(\S(?:.*?\S)?)_(?!\w)/g

export function markdownSpans(text: string): Span[] {
  const spans: Span[] = []
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) spans.push({ kind: "text", text: text.slice(last, m.index) })
    const [, code, strong, strong2, em, em2] = m
    if (code !== undefined) spans.push({ kind: "code", text: code })
    else if ((strong ?? strong2) !== undefined) spans.push({ kind: "strong", text: (strong ?? strong2)! })
    else spans.push({ kind: "em", text: (em ?? em2)! })
    last = m.index + m[0].length
  }
  if (last < text.length) spans.push({ kind: "text", text: text.slice(last) })

  return spans
}

const BULLET = /^\s*[-*+]\s+/
const NUMBER = /^\s*\d+[.)]\s+/

export function markdownBlocks(text: string): Block[] {
  const blocks: Block[] = []
  const lines = text.split("\n")
  let para: string[] = []
  const flush = () => {
    if (para.length) blocks.push({ kind: "para", spans: markdownSpans(para.join("\n")) })
    para = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (line.trimStart().startsWith("```")) {
      flush()
      const code: string[] = []
      while (++i < lines.length && !lines[i]!.trimStart().startsWith("```")) code.push(lines[i]!)
      blocks.push({ kind: "code", text: code.join("\n") })
    } else if (/^#{1,6}\s/.test(line)) {
      flush()
      blocks.push({ kind: "heading", spans: markdownSpans(line.replace(/^#+\s+/, "")) })
    } else if (BULLET.test(line) || NUMBER.test(line)) {
      flush()
      const ordered = NUMBER.test(line)
      const marker = ordered ? NUMBER : BULLET
      const items: Span[][] = []
      for (; i < lines.length && marker.test(lines[i]!); i++) items.push(markdownSpans(lines[i]!.replace(marker, "")))
      i--
      blocks.push({ kind: "list", ordered, items })
    } else if (!line.trim()) flush()
    else para.push(line)
  }
  flush()

  return blocks
}
