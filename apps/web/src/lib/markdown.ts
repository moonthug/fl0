// Just enough markdown to read an agent's messages; React renders the parts, so no HTML is ever injected.
export type Span = { kind: "text" | "strong" | "em" | "code"; text: string } | { kind: "link"; text: string; href: string }

// Only these schemes are kept, so a note can't carry a javascript: link.
const SAFE_HREF = /^(https?:|mailto:)/i

export type Block =
  | { kind: "para"; spans: Span[] }
  | { kind: "heading"; spans: Span[] }
  | { kind: "list"; ordered: boolean; items: Span[][] }
  | { kind: "code"; text: string }

const INLINE = /`([^`]+)`|\[([^\]\n]+)\]\(([^()\s]+)\)|\*\*(.+?)\*\*|(?<!\w)__(.+?)__(?!\w)|\*(\S(?:.*?\S)?)\*|(?<!\w)_(\S(?:.*?\S)?)_(?!\w)/g

export function markdownSpans(text: string): Span[] {
  const spans: Span[] = []
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) spans.push({ kind: "text", text: text.slice(last, m.index) })
    const [, code, linkText, href, strong, strong2, em, em2] = m
    if (code !== undefined) spans.push({ kind: "code", text: code })
    else if (linkText !== undefined) spans.push(SAFE_HREF.test(href!) ? { kind: "link", text: linkText, href: href! } : { kind: "text", text: m[0] })
    else if ((strong ?? strong2) !== undefined) spans.push({ kind: "strong", text: (strong ?? strong2)! })
    else spans.push({ kind: "em", text: (em ?? em2)! })
    last = m.index + m[0].length
  }
  if (last < text.length) spans.push({ kind: "text", text: text.slice(last) })

  // A refused link reads as text, so it joins the text around it.
  return spans.reduce<Span[]>((all, s) => {
    const prev = all.at(-1)
    if (prev?.kind === "text" && s.kind === "text") all[all.length - 1] = { kind: "text", text: prev.text + s.text }
    else all.push(s)
    return all
  }, [])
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

// The marks of raw markdown, for the Write tab to colour: heading hashes, list markers, emphasis, code ticks and link brackets.
const MARK = /^#{1,6}(?=\s)|^[ \t]*(?:[-*+]|\d+[.)])(?=\s)|\*\*|__|`+|\[|\]\([^)\s]*\)/gm

export function markdownMarks(text: string): { text: string; mark: boolean }[] {
  const parts: { text: string; mark: boolean }[] = []
  let last = 0
  for (const m of text.matchAll(MARK)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index), mark: false })
    const lead = m[0].length - m[0].trimStart().length
    if (lead) parts.push({ text: m[0].slice(0, lead), mark: false })
    parts.push({ text: m[0].slice(lead), mark: true })
    last = m.index + m[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last), mark: false })

  return parts
}
