import type { Readable, Writable } from "node:stream"
import { styleText } from "node:util"
import * as clack from "@clack/prompts"

export type Option = { value: string; label: string; hint?: string }
export type Tone = "done" | "info" | "warn" | "error"
// Says why an answer won't do, or nothing.
type Validate = (answer: string) => string | undefined

// How fl0 init talks to a person: what it shows, and what it asks.
export interface Prompter {
  // False when nobody answers, so a question with no good answer fails instead of asking again.
  readonly interactive: boolean
  intro(title: string, detail: string): void
  note(title: string, lines: string[]): void
  line(tone: Tone, text: string): void
  outro(text: string): void
  // Shows that work is going on until it ends.
  busy<T>(text: string, work: () => Promise<T>): Promise<T>
  ask(question: string, options?: { initial?: string; hint?: string; validate?: Validate }): Promise<string>
  // The value is never shown.
  secret(question: string, options?: { hint?: string; validate?: Validate }): Promise<string>
  confirm(question: string, fallback: boolean): Promise<boolean>
  select(question: string, options: Option[], fallback: string): Promise<string>
}

// Ctrl-C or Cancel part-way: init writes nothing.
export class Interrupted extends Error {
  constructor() {
    super("interrupted")
  }
}

// Said when init is stopped after it has written.
export const STOPPED = "Stopped. What was saved stays saved."

// A question with no answer to take under --yes.
export class NoAnswer extends Error {}

const MARKS: Record<Tone, string> = { done: "✓", info: "-", warn: "!", error: "✗" }

// Bare lines, for a script's log.
function plainScreen(print: (line: string) => void) {
  return {
    intro: () => {},
    note: (_title: string, lines: string[]) => lines.forEach(print),
    line: (tone: Tone, text: string) => print(`${MARKS[tone]} ${text}`),
    outro: print,
    busy: <T>(_text: string, work: () => Promise<T>) => work(),
  }
}

// fl0 init --yes: every default, and a clear failure where there is none.
export function defaultsPrompter(print: (line: string) => void = console.log): Prompter {
  const none = async (question: string): Promise<string> => {
    throw new NoAnswer(`${question} needs a value and has no default; run fl0 init without --yes`)
  }

  return {
    ...plainScreen(print),
    interactive: false,
    ask: none,
    secret: none,
    confirm: async (_question, fallback) => fallback,
    select: async (_question, _options, fallback) => fallback,
  }
}

export const INTERRUPT = Symbol("interrupt")
export type Answer = string | boolean | typeof INTERRUPT

// What a scripted prompter was asked, for tests to look at.
export type Asked = { question: string; initial?: string; options?: Option[] }

// For tests: each question takes the first unused answer whose pattern matches it, or its default as Enter would.
export function scriptedPrompter(answers: [string | RegExp, Answer][], print: (line: string) => void = () => {}): Prompter & { asked: Asked[] } {
  const left = [...answers]
  const asked: Asked[] = []
  const take = (question: string): Answer | undefined => {
    const at = left.findIndex(([pattern]) => (typeof pattern === "string" ? question.startsWith(pattern) : pattern.test(question)))
    if (at < 0) return undefined
    const [[, answer]] = left.splice(at, 1) as [[string | RegExp, Answer]]
    if (answer === INTERRUPT) throw new Interrupted()

    return answer
  }
  // A refused answer is asked again, as on a terminal.
  const typed = (question: string, initial = "", validate?: Validate): string => {
    for (;;) {
      const answer = take(question)
      const text = typeof answer === "string" ? answer : initial
      const problem = validate?.(text)
      if (!problem) return text
      print(problem)
      if (answer === undefined) throw new Error(`no answer left for ${question}: ${problem}`)
    }
  }

  return {
    ...plainScreen(print),
    interactive: true,
    asked,
    async ask(question, { initial, validate } = {}) {
      asked.push({ question, initial })

      return typed(question, initial, validate)
    },
    async secret(question, { validate } = {}) {
      asked.push({ question })

      return typed(question, "", validate)
    },
    async confirm(question, fallback) {
      asked.push({ question, initial: String(fallback) })
      const answer = take(question)

      return typeof answer === "boolean" ? answer : fallback
    },
    async select(question, options, fallback) {
      asked.push({ question, initial: fallback, options })
      const answer = take(question)
      if (typeof answer !== "string") return fallback
      if (!options.some(o => o.value === answer)) throw new Error(`${question} has no option ${answer}`)

      return answer
    },
  }
}

// A terminal, drawn by Clack.
export function clackPrompter(io: { input?: Readable; output?: Writable } = {}): Prompter {
  const answered = <T>(answer: T): Exclude<T, symbol> => {
    if (clack.isCancel(answer)) throw new Interrupted()

    return answer as Exclude<T, symbol>
  }
  const message = (question: string, hint?: string) => (hint ? `${question}\n${styleText("dim", hint)}` : question)
  // The spinner leaves a gap of its own, so the line after it adds none.
  let spaced = false
  const check = (validate?: Validate) => (answer: string | undefined) => validate?.(answer?.trim() ?? "")

  return {
    interactive: true,
    intro: (title, detail) => clack.intro(`${styleText(["bgCyan", "black"], ` ${title} `)}  ${styleText("dim", detail)}`, io),
    note: (title, lines) => clack.note(lines.join("\n"), title, { ...io, format: line => line }),
    line: (tone, text) => {
      clack.log[tone === "done" ? "success" : tone](text, { ...io, spacing: spaced ? 0 : 1 })
      spaced = false
    },
    outro: text => clack.outro(text, io),
    async busy(text, work) {
      const spinner = clack.spinner({ ...io, cancelMessage: STOPPED })
      // Clack ends the process itself on Ctrl-C here, with 0 as if all went well.
      const interrupted = () => void (process.exitCode = 130)
      process.once("exit", interrupted)
      spinner.start(text)
      try {
        return await work()
      } finally {
        process.off("exit", interrupted)
        spinner.clear()
        spaced = true
      }
    },
    ask: async (question, { initial, hint, validate } = {}) => (answered(await clack.text({ ...io, message: message(question, hint), initialValue: initial, validate: check(validate) })) ?? "").trim(),
    secret: async (question, { hint, validate } = {}) => (answered(await clack.password({ ...io, message: message(question, hint), validate: check(validate) })) ?? "").trim(),
    confirm: async (question, fallback) => answered(await clack.confirm({ ...io, message: question, initialValue: fallback })),
    select: async (question, options, fallback) => answered(await clack.select({ ...io, message: question, options, initialValue: fallback })),
  }
}
