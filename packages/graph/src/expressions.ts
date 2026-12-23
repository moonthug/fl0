import { TEMPLATE_ROOTS } from "./references.ts"

export type ExpressionSpan = { from: number; to: number; ref: string }

const ROOT_NAMES: ReadonlySet<string> = new Set(TEMPLATE_ROOTS)
const NAME_START = /[A-Za-z_]/
const NAME = /\w/

// Where each bare reference to the Run's data sits in a JSONata expression, for an editor to mark as it marks {{…}}.
export function expressionSpans(text: string): ExpressionSpan[] {
  const spans: ExpressionSpan[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (c === '"' || c === "'") i = skipString(text, i)
    else if (c === "/" && text[i + 1] === "*") i = skipComment(text, i)
    else if (c === "`") i = skipBackticks(text, i)
    else if (NAME_START.test(c) && !/[\w$.`]/.test(text[i - 1] ?? "")) {
      const path = readPath(text, i)
      if (path.segments.length > 1 && ROOT_NAMES.has(path.segments[0]!)) spans.push({ from: i, to: path.end, ref: path.segments.join(".") })
      i = path.end
    } else i++
  }

  return spans
}

// Whether the expression ends inside a string, a comment or a backticked name, where a reference can't be typed.
export function endsInLiteral(text: string): boolean {
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    const end = c === '"' || c === "'" ? skipString(text, i) : c === "/" && text[i + 1] === "*" ? skipComment(text, i) : c === "`" ? skipBackticks(text, i) : undefined
    if (end === Infinity) return true
    i = end ?? i + 1
  }

  return false
}

// Each skip returns the index just past what opens at `start`, or Infinity when it never closes.
function skipString(text: string, start: number): number {
  const quote = text[start]
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") i++
    else if (text[i] === quote) return i + 1
  }

  return Infinity
}

function skipComment(text: string, start: number): number {
  const end = text.indexOf("*/", start + 2)

  return end < 0 ? Infinity : end + 2
}

function skipBackticks(text: string, start: number): number {
  const end = text.indexOf("`", start + 1)

  return end < 0 ? Infinity : end + 1
}

// A dotted path of names, where JSONata quotes a name that isn't an identifier, such as a node id with a dash, in backticks.
function readPath(text: string, start: number): { segments: string[]; end: number } {
  const segments: string[] = []
  let i = start
  for (;;) {
    const segment = readName(text, i)
    if (!segment) break
    segments.push(segment.name)
    i = segment.end
    if (text[i] !== "." || !readName(text, i + 1)) break
    i++
  }

  return { segments, end: i }
}

function readName(text: string, i: number): { name: string; end: number } | undefined {
  if (text[i] === "`") {
    const end = text.indexOf("`", i + 1)

    return end > i + 1 ? { name: text.slice(i + 1, end), end: end + 1 } : undefined
  }
  if (!NAME_START.test(text[i] ?? "")) return undefined
  let end = i + 1
  while (end < text.length && NAME.test(text[end]!)) end++

  return { name: text.slice(i, end), end }
}
