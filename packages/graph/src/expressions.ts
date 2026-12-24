import { TEMPLATE_ROOTS } from "./references.ts"

// `segments` keeps a backticked name with a dot in it whole, which `ref` can't.
export type ExpressionSpan = { from: number; to: number; ref: string; segments: string[] }
const NAME_START = /[A-Za-z_]/
const NAME = /\w/

// Where each bare reference to the Run's data sits in a JSONata expression, for an editor to mark as it marks {{…}}.
// `roots` are the names a reference may start at: the templates' own, plus `output` on an edge's `when`.
export function expressionSpans(text: string, roots: readonly string[] = TEMPLATE_ROOTS): ExpressionSpan[] {
  const spans: ExpressionSpan[] = []
  scan(text, (from, { segments, end }) => {
    if (segments.length > 1 && roots.includes(segments[0]!)) spans.push({ from, to: end, ref: segments.join("."), segments })
  })

  return spans
}

// Whether the expression ends inside a string, a regex, a comment or a backticked name, where a reference can't be typed.
export function endsInLiteral(text: string): boolean {
  return scan(text, () => {})
}

// Walks the expression past its literals, handing over each path of names; true when it ends inside an unclosed literal.
function scan(text: string, onPath: (from: number, path: { segments: string[]; end: number }) => void): boolean {
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    const literal = c === '"' || c === "'" ? skipString(text, i)
      : c === "/" && text[i + 1] === "*" ? skipComment(text, i)
      : c === "/" && startsOperand(text, i) ? skipRegex(text, i)
      : c === "`" ? skipBackticks(text, i)
      : undefined
    if (literal === Infinity) return true
    if (literal !== undefined) i = literal
    else if (NAME_START.test(c) && !/[\w$.`]/.test(text[i - 1] ?? "")) {
      const path = readPath(text, i)
      onPath(i, path)
      i = path.end
    } else i++
  }

  return false
}

// A "/" is a regex where an operand may start, as after "(" or "and"; after a value it divides.
function startsOperand(text: string, at: number): boolean {
  const before = text.slice(0, at).trimEnd()
  if (!before) return true

  return /[([{,:?;=<>!+\-*%&|~]$/.test(before) || /(^|[^\w$.`])(and|or|in)$/.test(before)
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

function skipRegex(text: string, start: number): number {
  const end = skipString(text, start)

  return end === Infinity ? end : end + /^[a-z]*/.exec(text.slice(end))![0].length
}

function skipComment(text: string, start: number): number {
  const end = text.indexOf("*/", start + 2)

  return end < 0 ? Infinity : end + 2
}

function skipBackticks(text: string, start: number): number {
  const end = text.indexOf("`", start + 1)

  return end < 0 ? Infinity : end + 1
}

// A dotted path of names, where JSONata quotes a name that isn't an identifier, such as a node id with a dash, in backticks; space may sit around a dot.
function readPath(text: string, start: number): { segments: string[]; end: number } {
  const segments: string[] = []
  let i = start
  for (;;) {
    const segment = readName(text, i)
    if (!segment) break
    segments.push(segment.name)
    i = segment.end
    const dot = /^\s*\.\s*/.exec(text.slice(i))
    if (!dot || !readName(text, i + dot[0].length)) break
    i += dot[0].length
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
