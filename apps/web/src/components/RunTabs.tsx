import { useEffect, type ReactNode } from "react"
import type { RunTab } from "../lib/route.ts"

const TAB = "tab gap-2"
const TAB_ON = "tab tab-active gap-2"

// The Logs and Flow tabs of a Run or a compare; L and F switch them, except while typing. logsBadges sit beside Logs, end at the far end of the row.
export function RunTabs({ tab, onTab, logsBadges, end }: { tab?: RunTab; onTab(tab: RunTab | undefined): void; logsBadges?: ReactNode; end?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || el?.closest?.("input, textarea, select, [contenteditable=true]")) return
      if (e.key === "l" || e.key === "L") onTab(undefined)
      if (e.key === "f" || e.key === "F") onTab("flow")
    }
    window.addEventListener("keydown", onKey)

    return () => window.removeEventListener("keydown", onKey)
  }, [onTab])

  return (
    <div role="tablist" className="tabs tabs-border border-b border-base-300 px-2 text-sm">
      <button type="button" role="tab" aria-selected={tab !== "flow"} className={tab !== "flow" ? TAB_ON : TAB} onClick={() => onTab(undefined)}>
        Logs<kbd className="kbd kbd-xs">L</kbd>
        {logsBadges}
      </button>
      <button type="button" role="tab" aria-selected={tab === "flow"} className={tab === "flow" ? TAB_ON : TAB} onClick={() => onTab("flow")}>
        Flow<kbd className="kbd kbd-xs">F</kbd>
      </button>
      {end && <span className="ml-auto self-center">{end}</span>}
    </div>
  )
}
