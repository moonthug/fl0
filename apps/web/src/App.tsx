import { useNeedsYou } from "./lib/needsYou.ts"
import { ReactFlowProvider } from "@xyflow/react"
import { useRef } from "react"
import { FolderBadge } from "./components/FolderBadge.tsx"
import { HumanQuestions } from "./components/HumanQuestions.tsx"
import { NavTabs } from "./components/NavTabs.tsx"
import { VersionBadge } from "./components/VersionBadge.tsx"
import type { Part } from "./lib/attempts.ts"
import { useRoute, type FlowsView, type Route, type RunsFilter } from "./lib/route.ts"
import { useFolder } from "./lib/useFolder.ts"
import { useRuns } from "./lib/useRuns.ts"
import { useVersion } from "./lib/useVersion.ts"
import { EditorPage } from "./pages/EditorPage.tsx"
import { FlowsPage } from "./pages/FlowsPage.tsx"
import { RunsPage } from "./pages/RunsPage.tsx"

import { activeFamilies } from "./lib/runList.ts"
export type { Selection } from "./components/Inspector.tsx"

// The shell: which page shows, from the URL, and what the pages share.
export function App() {
  const [route, go] = useRoute()
  const { runs } = useRuns()
  const needsYou = useNeedsYou()
  const folder = useFolder()
  const version = useVersion()
  // What each page last showed, so a tab comes back to where it was left.
  const last = useRef<{ view?: FlowsView; flowId?: string; runId?: string; runsFilter?: RunsFilter }>({})

  if (route.page === "flows") last.current.view = route.view
  if (route.page === "editor" && route.flowId) last.current.flowId = route.flowId
  // A compare shows no one Run, so the Run open before it stays the one to come back to.
  if (route.page === "runs" && !route.compare) {
    last.current.runId = route.runId
    last.current.runsFilter = route.filter
  }

  const runsAsLeft = (): Route => ({ page: "runs", runId: last.current.runId, filter: last.current.runsFilter })

  function onGo(page: Route["page"]) {
    switch (page) {
      case "flows": return go({ page, view: last.current.view ?? {} })
      case "editor": return go({ page, flowId: last.current.flowId })
      case "runs": return go(runsAsLeft())
    }
  }

  // The version belongs to the brand; the folder comes next, so two canvases side by side can be told apart at a glance.
  const nav = (
    <>
      <VersionBadge info={version} />
      <FolderBadge folder={folder} />
      <NavTabs page={route.page} active={activeFamilies(runs)} needsYou={needsYou.items.length} onGo={onGo} />
    </>
  )

  return (
    <ReactFlowProvider>
      {route.page === "flows"
        // Setting the list replaces the entry, as filtering the Runs does, so back leaves the page.
        ? <FlowsPage view={route.view} onView={view => go({ page: "flows", view }, true)} nav={nav} />
        : route.page === "editor"
        // A URL without a Flow is one the editor fills in itself, so back doesn't land on it again.
        ? <EditorPage flowId={route.flowId} onFlow={flowId => go({ page: "editor", flowId }, !route.flowId)} nav={nav} />
        : (
            <RunsPage
              runId={route.runId}
              compare={route.compare}
              filter={route.filter}
              tab={route.tab}
              // Switching tab replaces the entry, so back leaves the Run rather than flipping tabs.
              onTab={tab => go(route.compare ? { page: "runs", compare: route.compare, tab } : { page: "runs", runId: route.runId, filter: route.filter, tab }, true)}
              // The Node to open belongs to the Run it was opened in, so it goes when another Run, or none, is picked.
              onSelect={runId => go({ page: "runs", runId, filter: withoutNode(route.filter) })}
              // A changed filter replaces the entry, so back leaves the page instead of undoing each filter.
              onFilter={filter => go({ page: "runs", runId: route.runId, filter, tab: route.tab }, true)}
              // An open Node is on the Logs tab, and opening rows replaces the entry so back still leaves the Run.
              onNode={(node, at) => go({ page: "runs", runId: route.runId, filter: withNode(route.filter, node, at) }, true)}
              onCompare={compare => go(compare ? { page: "runs", compare } : runsAsLeft())}
              nav={nav}
            />
          )}
      {/* Questions come from any run, whichever page shows. */}
      <HumanQuestions />
    </ReactFlowProvider>
  )
}

// The attempt and part are the Node's, so they go with it.
function withoutNode(filter: RunsFilter | undefined): RunsFilter | undefined {
  if (!filter?.node) return filter
  const { node: _node, attempt: _attempt, part: _part, ...rest } = filter

  return Object.keys(rest).length ? rest : undefined
}

function withNode(filter: RunsFilter | undefined, node: string | undefined, at?: { attempt?: number; part?: Part }): RunsFilter | undefined {
  return node ? { ...withoutNode(filter), node, ...(at?.attempt && { attempt: at.attempt }), ...(at?.part && { part: at.part }) } : withoutNode(filter)
}
