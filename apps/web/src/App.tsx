import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow } from "@xyflow/react"
import { useEffect, useMemo, useState } from "react"
import type { FlowNode as GraphNode } from "@fl0/graph"
import { Inspector } from "./components/Inspector.tsx"
import { api, type FlowEntry, type FlowSummary } from "./lib/api.ts"
import { toFlow } from "./lib/toFlow.ts"
import { NodeCard } from "./nodes/NodeCard.tsx"

const nodeTypes = { step: NodeCard }

export function App() {
  const [list, setList] = useState<FlowSummary[]>([])
  const [currentId, setCurrentId] = useState<string>()
  const [entry, setEntry] = useState<FlowEntry>()
  const [selected, setSelected] = useState<GraphNode>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    api.flows()
      .then(flows => {
        setList(flows)
        setCurrentId(flows[0]?.id)
      })
      .catch(err => setError(String(err)))
  }, [])

  useEffect(() => {
    if (!currentId) return
    setSelected(undefined)
    api.flow(currentId).then(setEntry).catch(err => setError(String(err)))
  }, [currentId])

  const flow = useMemo(() => (entry?.ok ? toFlow(entry.flow) : undefined), [entry])

  return (
    <div className="flex h-screen flex-col">
      <header className="navbar gap-3 border-b border-base-300 bg-base-200 px-4">
        <span className="text-xl font-extrabold tracking-tight">fl0</span>
        <select className="select select-sm w-56" value={currentId ?? ""} onChange={e => setCurrentId(e.target.value)} aria-label="Flow">
          {list.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        {entry && (entry.ok
          ? <span className="badge badge-success">valid</span>
          : <span className="badge badge-error">{entry.issues.length} issues</span>)}
      </header>

      {error && <div role="alert" className="alert alert-error m-4">{error}. Is the server running?</div>}

      {entry && !entry.ok && (
        <div role="alert" className="alert alert-warning m-4 flex-col items-start">
          {entry.issues.map(i => <span key={i.path + i.message}><code>{i.path || "(root)"}</code> {i.message}</span>)}
        </div>
      )}

      <main className="flex min-h-0 flex-1">
        {flow && (
          <div className="flex-1">
            <ReactFlow
              key={currentId}
              defaultNodes={flow.nodes}
              defaultEdges={flow.edges}
              nodeTypes={nodeTypes}
              forceColorMode="dark"
              fitView
              onNodeClick={(_, n) => setSelected(n.data.node as GraphNode)}
              onPaneClick={() => setSelected(undefined)}
            >
              <Background variant={BackgroundVariant.Dots} gap={18} />
              <Controls />
              <MiniMap pannable zoomable />
            </ReactFlow>
          </div>
        )}
        {selected && <Inspector node={selected} onClose={() => setSelected(undefined)} />}
      </main>
    </div>
  )
}
