import type { ReactNode } from "react"
import { Logo } from "./Logo.tsx"

// Every page's header: the brand and the shell's tabs, always in the same place, then the page's own controls.
export function PageHeader({ nav, children, end }: { nav: ReactNode; children?: ReactNode; end?: ReactNode }) {
  return (
    // It wraps when narrow, so no control runs off the screen.
    <header className="navbar shrink-0 flex-wrap gap-x-3 gap-y-2 border-b border-base-300 bg-base-200 px-4 py-3">
      <Logo className="h-9 w-auto shrink-0" />
      {nav}
      {children}
      {end && <div className="ml-auto flex items-center gap-3">{end}</div>}
    </header>
  )
}
