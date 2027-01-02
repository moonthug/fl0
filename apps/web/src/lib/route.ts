import { useCallback, useEffect, useState } from "react"
import type { Part } from "./attempts.ts"

// Where the app is, kept in the URL's hash so a reload or a shared link lands on the same page.
export type Route =
  | { page: "flows"; view: FlowsView }
  | { page: "editor"; flowId?: string }
  | { page: "runs"; runId?: string; compare?: [string, string]; filter?: RunsFilter; tab?: RunTab }

// What a view of the Logs shows; node is a failed Node's line to scroll to and open, at an attempt and a part of it.
export type LogsFilter = { flow?: string; run?: string; level?: "warn" | "fail"; nodeType?: string; q?: string; node?: string; attempt?: number; part?: Part }

// The statuses the Runs list filters by; running stands for waiting too, as both are in progress.
export const RUN_STATUSES = ["running", "succeeded", "failed", "stuck", "stopped"] as const
export type RunStatusFilter = (typeof RUN_STATUSES)[number]

// What only the Runs list narrows to: words to find, statuses, a period, and one of the ways a Flow's Runs ended without succeeding.
export type ListFilter = { find?: string; status?: RunStatusFilter[]; days?: Period; ending?: string }

// What the Runs page narrows to: a Flow, shared by the list and the Logs, the list's own filters and the Logs' own.
export type RunsFilter = { flow?: string } & ListFilter & Omit<LogsFilter, "flow" | "run">

// The picked Run's or compare's tab; Logs is the default, so it is never written. A compare has no Timeline.
export type RunTab = "flow" | "timeline"

export const PERIODS = ["7", "30", "all"] as const
export type Period = (typeof PERIODS)[number]

export const SORTS = ["name", "runs", "success", "time", "cost"] as const
export type SortKey = (typeof SORTS)[number]
export const DEFAULT_SORT: SortKey = "cost"

// How the Flows page is set, each left out at its default; reverse turns a column's own order round, and flow is the one in the panel.
export type FlowsView = { days?: Period; sort?: SortKey; reverse?: boolean; q?: string; flow?: string }

const LOG_KEYS = ["level", "nodeType", "q", "node"] as const
const PARTS: Part[] = ["input", "process", "output"]

function parseLogFilters(params: URLSearchParams): Omit<LogsFilter, "flow" | "run"> {
  const filter: Omit<LogsFilter, "flow" | "run"> = {}
  for (const key of LOG_KEYS) {
    const value = params.get(key)
    if (!value) continue
    if (key === "level") {
      if (value === "warn" || value === "fail") filter.level = value
    } else filter[key] = value
  }
  // An attempt and a part are the open Node's, so they mean nothing without one.
  if (filter.node) {
    const attempt = params.get("attempt")
    if (attempt && /^[1-9]\d*$/.test(attempt)) filter.attempt = Number(attempt)
    const part = PARTS.find(p => p === params.get("part"))
    if (part) filter.part = part
  }

  return filter
}

function parseView(query: string): FlowsView {
  const params = new URLSearchParams(query)
  const days = PERIODS.find(p => p === params.get("days"))
  const sort = SORTS.find(s => s === params.get("sort"))
  const q = params.get("q")
  const flow = params.get("flow")

  return { ...(days && { days }), ...(sort && { sort }), ...(params.has("reverse") && { reverse: true }), ...(q && { q }), ...(flow && { flow }) }
}

function parseRunsFilter(query: string): { filter?: RunsFilter } {
  const params = new URLSearchParams(query)
  const flow = params.get("flow")
  const ending = params.get("ending")
  const days = PERIODS.find(p => p === params.get("days"))
  const find = params.get("find")
  const asked = params.get("status")?.split(",") ?? []
  const status = RUN_STATUSES.filter(s => asked.includes(s))
  // An ending is one of a Flow's, so it means nothing alone.
  const filter: RunsFilter = { ...(flow && { flow, ...(ending && { ending }) }), ...(days && { days }), ...(find && { find }), ...(status.length && { status }), ...parseLogFilters(params) }

  return Object.keys(filter).length ? { filter } : {}
}

// The query of the set values, in the order given, or nothing when none is.
function queryOf(values: [string, string | undefined][]): string {
  const query = new URLSearchParams(values.flatMap(([key, value]) => (value ? [[key, value]] : []))).toString()

  return query && `?${query}`
}

// The hash of the Logs filtered as given: the Run's own when there is one, else every Run's on the Runs page.
export function logsHref({ run, ...filter }: LogsFilter): string {
  return formatRoute({ page: "runs", ...(run && { runId: run }), ...(Object.keys(filter).length && { filter }) })
}

export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#?\/?/, "").split("?")
  const [page, id, ...rest] = path.split("/")
  const named = id ? decoded(id) : undefined

  // #/logs is the Logs page's address from before it joined the Runs page, still in old links.
  if (page === "logs") {
    const run = new URLSearchParams(query).get("run")

    return { page: "runs", ...(run && { runId: run }), ...parseRunsFilter(query) }
  }
  const tabName = new URLSearchParams(query).get("tab")
  const flowTab = tabName === "flow"
  const runTab = tabName === "flow" || tabName === "timeline" ? tabName : undefined
  if (page === "runs" && id === "compare" && rest[0] && rest[1]) return { page, compare: [decoded(rest[0]), decoded(rest[1])], ...(flowTab && { tab: "flow" as const }) }
  if (page === "runs") return { page, ...(named && { runId: named }), ...parseRunsFilter(query), ...(named && runTab && { tab: runTab }) }
  // #/flows/<id> is the Editor's address from before the Flows page, still in old links.
  if (page === "flows" && named) return { page: "editor", flowId: named }
  if (page === "editor") return { page }
  if (page?.startsWith("editor-")) return { page: "editor", flowId: decoded(page.slice("editor-".length)) }

  return { page: "flows", view: page === "flows" ? parseView(query) : {} }
}

export function formatRoute(route: Route): string {
  if (route.page === "runs" && route.compare) return `#/runs/compare/${route.compare.map(encodeURIComponent).join("/")}${queryOf([["tab", route.tab]])}`
  if (route.page === "editor") return route.flowId ? `#editor-${encodeURIComponent(route.flowId)}` : "#editor"
  if (route.page === "flows") {
    const { days, sort, reverse, q, flow } = route.view

    return `#flows${queryOf([["days", days], ["sort", sort], ["reverse", reverse ? "1" : undefined], ["q", q], ["flow", flow]])}`
  }

  const run = route.runId ? `/${encodeURIComponent(route.runId)}` : ""

  const { flow, ending, days, find, status, level, nodeType, q, node, attempt, part } = route.filter ?? {}

  return `#/runs${run}${queryOf([["flow", flow], ["ending", ending], ["days", days], ["find", find], ["status", status?.join(",")], ["level", level], ["nodeType", nodeType], ["q", q], ["node", node], ["attempt", attempt?.toString()], ["part", part], ["tab", route.runId ? route.tab : undefined]])}`
}

// The hash that opens a Run's Logs at a Node, and at one of its attempts and parts when given.
export function nodeLink(runId: string, nodeId: string, attempt?: number, part?: Part): string {
  return formatRoute({ page: "runs", runId, filter: { node: nodeId, ...(attempt && { attempt }), ...(part && { part }) } })
}

// The current Route, and a way to go to another; it follows the browser's back and forward.
// replace swaps the current history entry instead of adding one, for a URL the app filled in itself.
export function useRoute(): [Route, (route: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState(() => canonical(location.hash))

  useEffect(() => {
    const onHash = () => setRoute(canonical(location.hash))
    window.addEventListener("hashchange", onHash)

    return () => window.removeEventListener("hashchange", onHash)
  }, [])

  const go = useCallback((next: Route, replace = false) => {
    const hash = formatRoute(next)
    if (hash === location.hash) return

    if (!replace) return void (location.hash = hash)

    // replaceState sends no hashchange, so the state is set here.
    history.replaceState(history.state, "", hash)
    setRoute(parseRoute(hash))
  }, [])

  return [route, go]
}

// The Route of a hash, with an old address such as #/logs swapped in place for the one it now means, so the address bar and back show it.
function canonical(hash: string): Route {
  const route = parseRoute(hash)
  if (/^#?\/?logs(\/|\?|$)/.test(hash)) history.replaceState(history.state, "", formatRoute(route))

  return route
}

// A hash typed by hand can hold a bad escape, which is read as it stands.
function decoded(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}
