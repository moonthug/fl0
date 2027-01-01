import type { Route } from "../lib/route.ts"

const TABS = [
  { page: "flows", label: "Flows" },
  { page: "editor", label: "Editor" },
  { page: "runs", label: "Runs" },
] as const

// The header's Flows, Editor and Runs tabs; active counts the Runs in progress, and needsYou those that need a person, in red, both as badges on Runs. Text only, so the tabs leave the Editor's header its room.
export function NavTabs({ page, active = 0, needsYou = 0, onGo }: { page: Route["page"]; active?: number; needsYou?: number; onGo(page: Route["page"]): void }) {
  return (
    <nav role="tablist" className="tabs tabs-box tabs-sm shrink-0 flex-nowrap" aria-label="Pages">
      {TABS.map(({ page: to, label }) => (
        <button key={to} type="button" role="tab" className={to === page ? "tab tab-active flex-nowrap gap-1.5" : "tab flex-nowrap gap-1.5"} aria-selected={to === page} onClick={() => onGo(to)}>
          {label}
          {to === "runs" && active > 0 && <span className="badge badge-xs badge-info" title={`${active} in progress`}>{active}</span>}
          {to === "runs" && needsYou > 0 && <span className="badge badge-xs badge-error" title={`${needsYou} need you`}>{needsYou}</span>}
        </button>
      ))}
    </nav>
  )
}
