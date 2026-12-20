import { useCallback, useEffect, useState } from "react"

// Where the app is, kept in the URL's hash so a reload or a shared link lands on the same page.
export type Route =
  | { page: "flows"; flowId?: string }
  | { page: "runs"; runId?: string; compare?: [string, string] }
  | { page: "logs"; filter: LogsFilter }

// What the Logs page shows; node is a failed Node's line to scroll to and open.
export type LogsFilter = { flow?: string; run?: string; level?: "warn" | "fail"; nodeType?: string; q?: string; node?: string }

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

// The hash of the Logs page filtered as given, for a link from a Run or a Node.
export function logsHref(filter: LogsFilter): string {
  return formatRoute({ page: "logs", filter })
}

export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#?\/?/, "").split("?")
  const [page, id, ...rest] = path.split("/")
  const named = id ? decoded(id) : undefined

  if (page === "logs") return { page, filter: parseFilter(query) }
  if (page === "runs" && id === "compare" && rest[0] && rest[1]) return { page, compare: [decoded(rest[0]), decoded(rest[1])] }
  if (page === "runs") return named ? { page, runId: named } : { page }
  if (page === "flows" && named) return { page, flowId: named }

  return { page: "flows" }
}

export function formatRoute(route: Route): string {
  if (route.page === "runs" && route.compare) return `#/runs/compare/${route.compare.map(encodeURIComponent).join("/")}`
  if (route.page === "logs") {
    const query = new URLSearchParams(FILTER_KEYS.flatMap(key => (route.filter[key] ? [[key, route.filter[key]!]] : []))).toString()

    return query ? `#/logs?${query}` : "#/logs"
  }
  const id = route.page === "runs" ? route.runId : route.flowId

  return id ? `#/${route.page}/${encodeURIComponent(id)}` : `#/${route.page}`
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
