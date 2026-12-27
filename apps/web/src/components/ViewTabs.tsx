import { useEffect, type ReactNode } from "react"

export type ViewTab<T extends string> = { id: T; label: string; key: string; badges?: ReactNode; disabled?: boolean }

const TAB = "tab gap-2"
const TAB_ON = "tab tab-active gap-2"

// The row of tabs under a header, one for each way to see what is open. Each has a letter that switches to it, except while typing or in a dialog. end is the far end of the row.
export function ViewTabs<T extends string>({ tabs, tab, onTab, end }: { tabs: ViewTab<T>[]; tab: T; onTab(tab: T): void; end?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || el?.closest?.("input, textarea, select, dialog, [contenteditable=true]")) return
      const to = tabs.find(t => t.key === e.key.toUpperCase())
      if (to && !to.disabled) onTab(to.id)
    }
    window.addEventListener("keydown", onKey)

    return () => window.removeEventListener("keydown", onKey)
  }, [tabs, onTab])

  return (
    <div role="tablist" className="tabs tabs-border shrink-0 border-b border-base-300 px-2 text-sm">
      {tabs.map(t => (
        <button key={t.id} type="button" role="tab" aria-selected={t.id === tab} disabled={t.disabled} className={t.id === tab ? TAB_ON : TAB} onClick={() => onTab(t.id)}>
          {t.label}<kbd className="kbd kbd-xs">{t.key}</kbd>
          {t.badges}
        </button>
      ))}
      {end && <div className="ml-auto flex flex-wrap items-center gap-1 self-center">{end}</div>}
    </div>
  )
}
