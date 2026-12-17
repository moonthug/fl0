import { ReactFlowProvider } from "@xyflow/react"
import { useRef } from "react"
import { HumanQuestions } from "./components/HumanQuestions.tsx"
import { NavTabs } from "./components/NavTabs.tsx"
import { useRoute, type Route } from "./lib/route.ts"
import { useRuns } from "./lib/useRuns.ts"
import { EditorPage } from "./pages/EditorPage.tsx"
import { RunsPage } from "./pages/RunsPage.tsx"

export type { Selection } from "./components/Inspector.tsx"

const IN_PROGRESS = new Set(["running", "waiting"])

// The shell: which page shows, from the URL, and what both pages share.
export function App() {
  const [route, go] = useRoute()
  const { runs } = useRuns()
  // The Flow and the Run last shown, so a tab comes back to where it was left.
  const last = useRef<{ flowId?: string; runId?: string }>({})

  if (route.page === "flows" && route.flowId) last.current.flowId = route.flowId
  if (route.page === "runs") last.current.runId = route.runId

  function onGo(page: Route["page"]) {
    go(page === "flows" ? { page, flowId: last.current.flowId } : { page, runId: last.current.runId })
  }

  const nav = <NavTabs page={route.page} active={runs.filter(r => IN_PROGRESS.has(r.status)).length} onGo={onGo} />

  return (
    <ReactFlowProvider>
      {route.page === "flows"
        // A URL without a Flow is one the editor fills in itself, so back doesn't land on it again.
        ? <EditorPage flowId={route.flowId} onFlow={flowId => go({ page: "flows", flowId }, !route.flowId)} nav={nav} />
        : <RunsPage runId={route.runId} onSelect={runId => go({ page: "runs", runId })} nav={nav} />}
      {/* Questions come from any run, whichever page shows. */}
      <HumanQuestions />
    </ReactFlowProvider>
  )
}
