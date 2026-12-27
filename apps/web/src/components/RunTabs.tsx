import type { ReactNode } from "react"
import type { RunTab } from "../lib/route.ts"
import { ViewTabs } from "./ViewTabs.tsx"

// The Logs and Flow tabs of a Run or a compare. logsBadges sit beside Logs, end at the far end of the row.
export function RunTabs({ tab, onTab, logsBadges, end }: { tab?: RunTab; onTab(tab: RunTab | undefined): void; logsBadges?: ReactNode; end?: ReactNode }) {
  return (
    <ViewTabs
      tabs={[{ id: "logs", label: "Logs", key: "L", badges: logsBadges }, { id: "flow", label: "Flow", key: "F" }]}
      tab={tab ?? "logs"}
      onTab={to => onTab(to === "flow" ? to : undefined)}
      end={end}
    />
  )
}
