import { templateSpans } from "./templates.ts"

export const SHELLS = ["sh", "bash", "node", "ts"] as const
export type Shell = (typeof SHELLS)[number]

// Node 24 runs TypeScript by stripping its types, as an ES module.
export const TS_FLAG = "--input-type=module-typescript"

const PROGRAM: Record<Shell, string[]> = { sh: ["sh", "-c"], bash: ["bash", "-c"], node: ["node", "-e"], ts: ["node", TS_FLAG, "-e"] }

// node and ts read values as process.argv[n] rather than through a shell.
export function isNodeLike(shell: Shell): boolean {
  return shell === "node" || shell === "ts"
}

export type Quoting = "none" | "single" | "double"

type Frame = { kind: "none" | "double"; sub: boolean; depth: number }

// The quotes each character of a POSIX shell script sits in; a $(…) starts afresh, even inside double quotes.
export function shellQuoting(text: string): Quoting[] {
  const out: Quoting[] = new Array(text.length)
  const stack: Frame[] = [{ kind: "none", sub: false, depth: 0 }]
  let single = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    const top = stack[stack.length - 1]!
    if (single) {
      out[i] = "single"
      if (c === "'") single = false
      continue
    }
    out[i] = top.kind
    if (c === "\\") {
      if (i + 1 < text.length) out[++i] = top.kind
      continue
    }
    if (c === "$" && text[i + 1] === "(") {
      out[++i] = top.kind
      stack.push({ kind: "none", sub: true, depth: 0 })
      continue
    }
    if (top.kind === "double") {
      if (c === '"') stack.pop()
      continue
    }
    if (c === "'") {
      single = true
      out[i] = "single"
    } else if (c === '"') {
      stack.push({ kind: "double", sub: false, depth: 0 })
      out[i] = "double"
    } else if (top.sub && c === "(") {
      top.depth++
    } else if (top.sub && c === ")") {
      if (top.depth > 0) top.depth--
      else stack.pop()
    }
  }

  return out
}

const WORD = /[A-Za-z0-9_]/

// How sh reads argument n where a {{…}} stood, so the value stays one word whatever quotes surround it.
function shellRef(n: number, quoting: Quoting | undefined, next: string | undefined): string {
  const braced = n > 9 ? `\${${n}}` : `$${n}`
  if (quoting === "double") return n > 9 || (next !== undefined && WORD.test(next)) ? `\${${n}}` : braced
  if (quoting === "single") return `'"${braced}"'`

  return `"${braced}"`
}

// The argv a shell and script run as: each distinct {{ref}} becomes its own argument that the script reads, so a value never becomes code.
export function scriptArgv(shell: Shell, script: string): string[] {
  const spans = templateSpans(script)
  const program = PROGRAM[shell]
  const node = isNodeLike(shell)
  if (spans.length === 0) return [...program, script]
  const numbers = new Map<string, number>()
  const values: string[] = []
  const quoting = node ? [] : shellQuoting(script)
  let text = ""
  let at = 0
  for (const span of spans) {
    let n = numbers.get(span.ref)
    if (n === undefined) {
      values.push(script.slice(span.from, span.to))
      n = values.length
      numbers.set(span.ref, n)
    }
    text += script.slice(at, span.from) + (node ? `process.argv[${n}]` : shellRef(n, quoting[span.from], script[span.to]))
    at = span.to
  }
  text += script.slice(at)

  // Node reads options after -e, so ts puts its values after -- lest one such as --version run instead of the script.
  if (shell === "ts") return [...program, text, "--", ...values]
  // sh's $0 is its name, as fl0's commands have always passed it; node and ts take values from argv[1].
  return node ? [...program, text, ...values] : [...program, text, shell, ...values]
}

// The argv a script or gate node runs, before its {{…}} are filled in.
export function commandOf(node: { cmd?: string[]; shell?: Shell; script?: string }): string[] {
  if (node.cmd) return node.cmd

  return node.shell && node.script !== undefined ? scriptArgv(node.shell, node.script) : []
}
