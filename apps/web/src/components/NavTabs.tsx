import { Activity, ScrollText, Workflow } from "lucide-react"
import type { Route } from "../lib/route.ts"

const TABS = [
  { page: "flows", label: "Flows", Icon: Workflow },
  { page: "runs", label: "Runs", Icon: Activity },
  { page: "logs", label: "Logs", Icon: ScrollText },
] as const

// The header's Flows, Runs and Logs tabs; active counts the Runs in progress, shown as a badge on Runs.
export function NavTabs({ page, active = 0, onGo }: { page: Route["page"]; active?: number; onGo(page: Route["page"]): void }) {
  return (
    <nav role="tablist" className="tabs tabs-box tabs-sm shrink-0 flex-nowrap" aria-label="Pages">
      {TABS.map(({ page: to, label, Icon }) => (
        <button key={to} type="button" role="tab" className={to === page ? "tab tab-active flex-nowrap gap-1.5" : "tab flex-nowrap gap-1.5"} aria-selected={to === page} onClick={() => onGo(to)}>
          <Icon className="size-4" aria-hidden />
          {label}
          {to === "runs" && active > 0 && <span className="badge badge-xs badge-info" title={`${active} in progress`}>{active}</span>}
        </button>
      ))}
    </nav>
  )
}
