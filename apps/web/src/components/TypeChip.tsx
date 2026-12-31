import { Asterisk, CircleDot, Database, GitBranch, Plug, Scale, ShieldCheck, SquareTerminal, User, Workflow, type LucideIcon } from "lucide-react"
import { TYPE_FILL } from "../nodes/typeFill.ts"
import { typeName } from "../nodes/typeName.ts"

const TYPE_ICON: Record<string, LucideIcon> = {
  trigger: Plug, agent: Asterisk, script: SquareTerminal, gate: ShieldCheck, decision: Scale, store: Database, human: User, subflow: Workflow, end: GitBranch,
}

const SIZE = { xs: { box: "size-4", icon: "size-2.5" }, sm: { box: "size-5", icon: "size-3.5" } }

// A Node type's icon on its hue, for where only the type is known.
export function TypeChip({ type, size = "sm" }: { type: string; size?: keyof typeof SIZE }) {
  const Icon = TYPE_ICON[type] ?? CircleDot

  return (
    <span className={`flex ${SIZE[size].box} shrink-0 items-center justify-center rounded text-base-100 ${TYPE_FILL[type] ?? "bg-base-300"}`} title={typeName(type)} aria-hidden>
      <Icon className={SIZE[size].icon} strokeWidth={2.5} />
    </span>
  )
}
