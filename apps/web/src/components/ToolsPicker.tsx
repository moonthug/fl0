import { useState } from "react"

type Props = { id: string; items: string[]; options: string[]; change(next: string[]): void }

// A tick box per Claude Code tool, then any other the node names, such as an MCP tool, so nothing stored is hidden.
export function ToolsPicker({ id, items, options, change }: Props) {
  const [adding, setAdding] = useState("")
  const others = items.filter(t => !options.includes(t))
  const set = (tool: string, on: boolean) => change(on ? [...items, tool] : items.filter(t => t !== tool))
  const add = () => {
    const tool = adding.trim()
    if (tool && !items.includes(tool)) change([...items, tool])
    setAdding("")
  }

  return (
    <div className="flex flex-col gap-1">
      <ul id={id} className="grid grid-cols-3 gap-x-2 gap-y-0.5" aria-label="Tools">
        {[...options, ...others].map(tool => (
          <li key={tool} className="min-w-0">
            <label className="flex cursor-pointer items-center gap-1.5 text-xs" title={tool}>
              <input type="checkbox" className="checkbox checkbox-xs checkbox-primary" checked={items.includes(tool)} onChange={e => set(tool, e.target.checked)} />
              <span className="truncate font-mono">{tool}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="join w-full">
        <input
          type="text"
          className="input input-sm join-item w-full font-mono"
          placeholder="mcp__server__tool"
          aria-label="Another tool"
          value={adding}
          onChange={e => setAdding(e.target.value)}
          onKeyDown={e => {
            if (e.key !== "Enter") return
            e.preventDefault()
            add()
          }}
        />
        <button type="button" className="btn btn-sm join-item" onClick={add} disabled={!adding.trim()}>Add</button>
      </div>
    </div>
  )
}
