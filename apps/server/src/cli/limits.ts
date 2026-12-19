import { RETRY_TYPES, type Flow } from "@fl0/graph"
import type { NodeLimits } from "@fl0/engine"

export type LimitOptions = { budget?: string; nodeBudget?: string[]; attempts?: string[] }

export type Limits = { budgetUsd?: number; nodes?: Record<string, NodeLimits> }

// Commander calls this once per use of a repeatable option.
export const collect = (value: string, previous: string[] = []) => [...previous, value]

const BUDGET = "a budget must be a positive number of dollars"
const ATTEMPTS = "attempts must be a whole number of 1 or more"

// The limits fl0 run's options set for a Run, or what is wrong with them; undefined when none was given.
export function limitsFrom(flow: Flow, options: LimitOptions): { limits?: Limits } | { error: string } {
  const limits: Limits = {}

  if (options.budget !== undefined) {
    const usd = positive(options.budget)
    if (usd === undefined) return { error: `--budget ${options.budget}: ${BUDGET}` }
    limits.budgetUsd = usd
  }

  const set = (option: string, pair: string, field: keyof NodeLimits, check: (value: string) => number | undefined, problem: string, allows: (type: string) => string | undefined): string | undefined => {
    const at = pair.indexOf("=")
    if (at < 1) return `${option} ${pair}: give it as node=value`
    const nodeId = pair.slice(0, at)
    const node = flow.nodes.find(n => n.id === nodeId)
    if (!node) return `${option} ${pair}: no node "${nodeId}" in ${flow.id}`
    const refused = allows(node.type)
    if (refused) return `${option} ${pair}: ${nodeId} is ${refused}`
    const value = check(pair.slice(at + 1))
    if (value === undefined) return `${option} ${pair}: ${problem}`
    limits.nodes = { ...limits.nodes, [nodeId]: { ...limits.nodes?.[nodeId], [field]: value } }

    return undefined
  }

  for (const pair of options.nodeBudget ?? []) {
    const error = set("--node-budget", pair, "budgetUsd", positive, BUDGET, type => (type === "agent" ? undefined : `${article(type)} ${type} node, and only an agent node has a budget`))
    if (error) return { error }
  }
  for (const pair of options.attempts ?? []) {
    const error = set("--attempts", pair, "maxAttempts", whole, ATTEMPTS, type => (RETRY_TYPES.includes(type as never) ? undefined : `${article(type)} ${type} node, which has no retry`))
    if (error) return { error }
  }

  return Object.keys(limits).length ? { limits } : {}
}

// fl0 run's arguments, rebuilt so a command printed for someone to run elsewhere asks for the same limits.
export function runArgs(target: string, pairs: string[], options: LimitOptions): string[] {
  const limits = [
    ...(options.budget !== undefined ? ["--budget", options.budget] : []),
    ...(options.nodeBudget ?? []).flatMap(pair => ["--node-budget", pair]),
    ...(options.attempts ?? []).flatMap(pair => ["--attempts", pair]),
  ]
  const dashed = pairs.some(pair => pair.startsWith("-"))

  return [target, ...limits, ...(dashed ? ["--"] : []), ...pairs]
}

const positive = (text: string) => {
  const n = Number(text)

  return text.trim() !== "" && Number.isFinite(n) && n > 0 ? n : undefined
}

const whole = (text: string) => {
  const n = Number(text)

  return text.trim() !== "" && Number.isInteger(n) && n >= 1 ? n : undefined
}

const article = (word: string) => (/^[aeiou]/.test(word) ? "an" : "a")
