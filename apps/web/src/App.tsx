import { ReactFlowProvider } from "@xyflow/react"
import { useRef } from "react"
import { FolderBadge } from "./components/FolderBadge.tsx"
import { HumanQuestions } from "./components/HumanQuestions.tsx"
import { NavTabs } from "./components/NavTabs.tsx"
import { useRoute, type FlowsView, type LogsFilter, type Route, type RunsFilter } from "./lib/route.ts"
import { useFolder } from "./lib/useFolder.ts"
import { useRuns } from "./lib/useRuns.ts"
import { EditorPage } from "./pages/EditorPage.tsx"
import { FlowsPage } from "./pages/FlowsPage.tsx"
import { LogsPage } from "./pages/LogsPage.tsx"
import { RunsPage } from "./pages/RunsPage.tsx"

export type { Selection } from "./components/Inspector.tsx"

const IN_PROGRESS = new Set(["running", "waiting"])

// The shell: which page shows, from the URL, and what the pages share.
export function App() {
  const [route, go] = useRoute()
  const { runs } = useRuns()
  const folder = useFolder()
  // What each page last showed, so a tab comes back to where it was left.
  const last = useRef<{ view?: FlowsView; flowId?: string; runId?: string; runsFilter?: RunsFilter; logs?: LogsFilter }>({})

  if (route.page === "flows") last.current.view = route.view
  if (route.page === "editor" && route.flowId) last.current.flowId = route.flowId
  // A compare shows no one Run, so the Run open before it stays the one to come back to.
  if (route.page === "runs" && !route.compare) {
    last.current.runId = route.runId
    last.current.runsFilter = route.filter
  }
  if (route.page === "logs") last.current.logs = route.filter

  const runsAsLeft = (): Route => ({ page: "runs", runId: last.current.runId, filter: last.current.runsFilter })

  function onGo(page: Route["page"]) {
    switch (page) {
      case "flows": return go({ page, view: last.current.view ?? {} })
      case "editor": return go({ page, flowId: last.current.flowId })
      case "runs": return go(runsAsLeft())
      case "logs": return go({ page, filter: last.current.logs ?? {} })
    }
  }

  // The folder comes first, beside the brand, so two canvases side by side can be told apart at a glance.
  const nav = (
    <>
      <FolderBadge folder={folder} />
      <NavTabs page={route.page} active={runs.filter(r => IN_PROGRESS.has(r.status)).length} onGo={onGo} />
    </>
  )

  return (
    <ReactFlowProvider>
      {route.page === "flows"
        // Setting the list replaces the entry, as on the Logs page, so back leaves the page.
        ? <FlowsPage view={route.view} onView={view => go({ page: "flows", view }, true)} nav={nav} />
        : route.page === "editor"
        // A URL without a Flow is one the editor fills in itself, so back doesn't land on it again.
        ? <EditorPage flowId={route.flowId} onFlow={flowId => go({ page: "editor", flowId }, !route.flowId)} nav={nav} />
        : route.page === "logs"
          // A changed filter replaces the entry, so back leaves the Logs page instead of undoing each filter.
          ? <LogsPage filter={route.filter} onFilter={filter => go({ page: "logs", filter }, true)} nav={nav} />
          : (
            <RunsPage
              runId={route.runId}
              compare={route.compare}
              filter={route.filter}
              tab={route.tab}
              node={route.node}
              // Switching tab replaces the entry, so back leaves the Run rather than flipping tabs.
              onTab={tab => go(route.compare ? { page: "runs", compare: route.compare, tab } : { page: "runs", runId: route.runId, filter: route.filter, tab, node: route.node }, true)}
              // An open Node is on the Logs tab, and opening rows replaces the entry so back still leaves the Run.
              onNode={node => go({ page: "runs", runId: route.runId, filter: route.filter, node }, true)}
              onSelect={runId => go({ page: "runs", runId, filter: route.filter })}
              onFilter={filter => go({ page: "runs", runId: route.runId, filter, tab: route.tab, node: route.node }, true)}
              onCompare={compare => go(compare ? { page: "runs", compare } : runsAsLeft())}
              nav={nav}
            />
          )}
      {/* Questions come from any run, whichever page shows. */}
      <HumanQuestions />
    </ReactFlowProvider>
  )
}
