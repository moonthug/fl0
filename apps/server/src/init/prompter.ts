import { createInterface } from "node:readline/promises"
import { Writable } from "node:stream"

export type Option = { value: string; label: string }

// What fl0 init asks a person; every question names its default, so --yes and Enter take the same answer.
export interface Prompter {
  // False when nobody answers, so a question with no good answer fails instead of asking again.
  readonly interactive: boolean
  ask(question: string, options?: { default?: string; help?: string[]; required?: boolean }): Promise<string>
  // "" keeps the value there is; the value is never shown.
  secret(question: string, options?: { hasValue?: boolean; help?: string[]; required?: boolean }): Promise<string>
  confirm(question: string, fallback: boolean): Promise<boolean>
  choose(question: string, options: Option[], settings?: { multi?: boolean; defaults?: string[] }): Promise<string[]>
}

// Ctrl-C (or the end of input) part-way: init writes nothing.
export class Interrupted extends Error {
  constructor() {
    super("interrupted")
  }
}

// A question with no answer to take under --yes.
export class NoAnswer extends Error {}

// fl0 init --yes: every default, and a clear failure where there is none.
export function defaultsPrompter(): Prompter {
  return {
    interactive: false,
    async ask(question, { default: fallback, required } = {}) {
      if (fallback === undefined && required) throw new NoAnswer(`${question} needs a value and has no default; run fl0 init without --yes`)

      return fallback ?? ""
    },
    async secret(question, { hasValue, required } = {}) {
      if (!hasValue && required) throw new NoAnswer(`${question} needs a value and has no default; run fl0 init without --yes`)

      return ""
    },
    confirm: async (_question, fallback) => fallback,
    choose: async (_question, _options, { defaults = [] } = {}) => defaults,
  }
}

export const INTERRUPT = Symbol("interrupt")
export type Answer = string | boolean | string[] | typeof INTERRUPT

// What a scripted prompter was asked, for tests to look at.
export type Asked = { question: string; default?: string; defaults?: string[]; hasValue?: boolean; options?: Option[] }

// For tests: each question takes the first unused answer whose pattern matches it, or its default as Enter would.
export function scriptedPrompter(answers: [string | RegExp, Answer][]): Prompter & { asked: Asked[] } {
  const left = [...answers]
  const asked: Asked[] = []
  const take = (question: string): Answer | undefined => {
    const at = left.findIndex(([pattern]) => (typeof pattern === "string" ? question.startsWith(pattern) : pattern.test(question)))
    if (at < 0) return undefined
    const [[, answer]] = left.splice(at, 1) as [[string | RegExp, Answer]]
    if (answer === INTERRUPT) throw new Interrupted()

    return answer
  }

  return {
    interactive: true,
    asked,
    async ask(question, { default: fallback } = {}) {
      asked.push({ question, default: fallback })
      const answer = take(question)

      return typeof answer === "string" && answer !== "" ? answer : (fallback ?? "")
    },
    async secret(question, { hasValue } = {}) {
      asked.push({ question, hasValue })
      const answer = take(question)

      return typeof answer === "string" ? answer : ""
    },
    async confirm(question, fallback) {
      asked.push({ question, default: String(fallback) })
      const answer = take(question)

      return typeof answer === "boolean" ? answer : fallback
    },
    async choose(question, options, { defaults = [] } = {}) {
      asked.push({ question, defaults, options })
      const answer = take(question)

      return Array.isArray(answer) ? answer : defaults
    },
  }
}

// A terminal: readline, with a secret's typing hidden and Ctrl-C turned into Interrupted.
export function ttyPrompter(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
  // Ctrl-C between questions, as while an adapter check runs: readline holds the terminal raw, so no SIGINT reaches the process.
  onStop: () => void = () => process.exit(130),
): Prompter {
  let muted = false
  const shown = new Writable({
    write(chunk, encoding, done) {
      if (!muted) output.write(chunk, encoding)
      done()
    },
  })
  const rl = createInterface({ input, output: shown, terminal: (input as { isTTY?: boolean }).isTTY ?? false })
  // Lines are queued as they come, so answers piped in ahead of their questions aren't lost.
  const lines: string[] = []
  let waiting: ((line: string | undefined) => void) | undefined
  let stopped = false
  const deliver = (line: string | undefined) => {
    const resolve = waiting
    waiting = undefined
    resolve?.(line)
  }
  rl.on("line", line => (waiting ? deliver(line) : lines.push(line)))
  rl.on("SIGINT", () => {
    stopped = true
    if (waiting) return deliver(undefined)
    output.write("\nstopped\n")
    onStop()
  })
  rl.on("close", () => {
    stopped = true
    deliver(undefined)
  })

  const question = async (text: string): Promise<string> => {
    if (stopped && !lines.length) throw new Interrupted()
    rl.setPrompt(text)
    rl.prompt()
    const line = lines.length ? lines.shift() : stopped ? undefined : await new Promise<string | undefined>(resolve => (waiting = resolve))
    if (line === undefined) throw new Interrupted()
    if (!(input as { isTTY?: boolean }).isTTY) output.write("\n")

    return line.trim()
  }
  const help = (lines: string[] = []) => {
    for (const line of lines) output.write(`  ${line}\n`)
  }

  return {
    interactive: true,
    async ask(text, { default: fallback, help: lines } = {}) {
      help(lines)
      const answer = await question(`${text}${fallback ? ` [${fallback}]` : ""}: `)

      return answer || (fallback ?? "")
    },
    async secret(text, { hasValue, help: lines } = {}) {
      help(lines)
      output.write(`${text}${hasValue ? " [set; Enter keeps it]" : ""} (hidden): `)
      muted = true
      try {
        return await question("")
      } finally {
        muted = false
        output.write("\n")
      }
    },
    async confirm(text, fallback) {
      for (;;) {
        const answer = (await question(`${text} ${fallback ? "[Y/n]" : "[y/N]"} `)).toLowerCase()
        if (!answer) return fallback
        if (["y", "yes"].includes(answer)) return true
        if (["n", "no"].includes(answer)) return false
      }
    },
    async choose(text, options, { multi = false, defaults = [] } = {}) {
      output.write(`${text}${multi ? " (numbers separated by commas, or none)" : ""}\n`)
      options.forEach((o, i) => output.write(`  ${i + 1}. ${o.label}\n`))
      const shownDefault = defaults.map(d => options.findIndex(o => o.value === d) + 1).filter(n => n > 0).join(",")
      for (;;) {
        const answer = await question(`> ${shownDefault || multi ? `[${shownDefault || "none"}] ` : ""}`)
        if (!answer) return defaults
        if (multi && answer === "none") return []
        const picked = answer.split(/[\s,]+/).filter(Boolean).map(a => options[Number(a) - 1]?.value ?? options.find(o => o.value === a)?.value)
        if (picked.every(p => p !== undefined) && (multi || picked.length === 1)) return picked as string[]
        output.write(`  pick ${multi ? "numbers" : "a number"} from 1 to ${options.length}\n`)
      }
    },
  }
}
