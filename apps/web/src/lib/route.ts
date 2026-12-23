import { useCallback, useEffect, useState } from "react"

// Where the app is, kept in the URL's hash so a reload or a shared link lands on the same page.
export type Route =
  | { page: "flows"; view: FlowsView }
  | { page: "editor"; flowId?: string }
  | { page: "runs"; runId?: string; compare?: [string, string]; filter?: RunsFilter; tab?: RunTab; node?: string }
  | { page: "logs"; filter: LogsFilter }

// What the Logs page shows; node is a failed Node's line to scroll to and open.
export type LogsFilter = { flow?: string; run?: string; level?: "warn" | "fail"; nodeType?: string; q?: string; node?: string }

// What the Runs page's list narrows to: a Flow, and one of the ways its Runs ended without succeeding, over a period.
export type RunsFilter = { flow?: string; ending?: string; days?: Period }

// The picked Run's or compare's tab; Logs is the default, so only Flow is ever written.
export type RunTab = "flow"

export const PERIODS = ["7", "30", "all"] as const
export type Period = (typeof PERIODS)[number]

export const SORTS = ["name", "runs", "success", "time", "cost"] as const
export type SortKey = (typeof SORTS)[number]
export const DEFAULT_SORT: SortKey = "cost"

// How the Flows page is set, each left out at its default; reverse turns a column's own order round, and flow is the one in the panel.
export type FlowsView = { days?: Period; sort?: SortKey; reverse?: boolean; q?: string; flow?: string }

const FILTER_KEYS = ["flow", "run", "level", "nodeType", "q", "node"] as const

function parseFilter(query: string): LogsFilter {
  const params = new URLSearchParams(query)
  const filter: LogsFilter = {}
  for (const key of FILTER_KEYS) {
    const value = params.get(key)
    if (!value) continue
    if (key === "level") {
      if (value === "warn" || value === "fail") filter.level = value
    } else filter[key] = value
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
  if (!flow) return {}

  // An ending is one of a Flow's, and the period is the ending's, so neither means anything alone.
  return { filter: { flow, ...(ending && { ending, ...(days && { days }) }) } }
}

// The query of the set values, in the order given, or nothing when none is.
function queryOf(values: [string, string | undefined][]): string {
  const query = new URLSearchParams(values.flatMap(([key, value]) => (value ? [[key, value]] : []))).toString()

  return query && `?${query}`
}

// The hash of the Logs page filtered as given, for a link from a Run or a Node.
export function logsHref(filter: LogsFilter): string {
  return formatRoute({ page: "logs", filter })
}

export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#?\/?/, "").split("?")
  const [page, id, ...rest] = path.split("/")
  const named = id ? decoded(id) : undefined

  if (page === "logs") return { page, filter: parseFilter(query) }
  const params = new URLSearchParams(query)
  const flowTab = params.get("tab") === "flow"
  if (page === "runs" && id === "compare" && rest[0] && rest[1]) return { page, compare: [decoded(rest[0]), decoded(rest[1])], ...(flowTab && { tab: "flow" as const }) }
  if (page === "runs") {
    const node = params.get("node")

    // The tab and the open Node are a picked Run's, so neither means anything without one.
    return { page, ...(named && { runId: named }), ...parseRunsFilter(query), ...(named && flowTab && { tab: "flow" as const }), ...(named && node && { node }) }
  }
  // #/flows/<id> is the Editor's address from before the Flows page, still in old links.
  if (page === "flows" && named) return { page: "editor", flowId: named }
  if (page === "editor") return { page }
  if (page?.startsWith("editor-")) return { page: "editor", flowId: decoded(page.slice("editor-".length)) }

  return { page: "flows", view: page === "flows" ? parseView(query) : {} }
}

export function formatRoute(route: Route): string {
  if (route.page === "runs" && route.compare) return `#/runs/compare/${route.compare.map(encodeURIComponent).join("/")}${queryOf([["tab", route.tab]])}`
  if (route.page === "logs") return `#/logs${queryOf(FILTER_KEYS.map(key => [key, route.filter[key]]))}`
  if (route.page === "editor") return route.flowId ? `#editor-${encodeURIComponent(route.flowId)}` : "#editor"
  if (route.page === "flows") {
    const { days, sort, reverse, q, flow } = route.view

    return `#flows${queryOf([["days", days], ["sort", sort], ["reverse", reverse ? "1" : undefined], ["q", q], ["flow", flow]])}`
  }

  const run = route.runId ? `/${encodeURIComponent(route.runId)}` : ""

  return `#/runs${run}${queryOf([["flow", route.filter?.flow], ["ending", route.filter?.ending], ["days", route.filter?.days], ["tab", route.runId ? route.tab : undefined], ["node", route.runId ? route.node : undefined]])}`
}

// The current Route, and a way to go to another; it follows the browser's back and forward.
// replace swaps the current history entry instead of adding one, for a URL the app filled in itself.
export function useRoute(): [Route, (route: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState(() => parseRoute(location.hash))

  useEffect(() => {
    const onHash = () => setRoute(parseRoute(location.hash))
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

// A hash typed by hand can hold a bad escape, which is read as it stands.
function decoded(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}
