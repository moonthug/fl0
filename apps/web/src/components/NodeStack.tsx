import { NodeMark, type NamedNode } from "./NodeName.tsx"

// Nodes in the order they ran, top to bottom, joined by a line as on the canvas.
export function NodeStack({ nodes, label }: { nodes: (NamedNode & { id: string })[]; label: string }) {
  return (
    <ol aria-label={label} className="flex flex-col text-base-content">
      {nodes.map((node, i) => (
        <li key={node.id} className="relative flex items-center gap-2 py-1">
          {i < nodes.length - 1 && <span data-joined className="absolute top-1/2 left-[9px] h-full w-0.5 bg-base-content/25" aria-hidden />}
          <NodeMark {...node} size={20} />
          <span className="min-w-0 truncate font-medium" title={node.label}>{node.label}</span>
        </li>
      ))}
    </ol>
  )
}
