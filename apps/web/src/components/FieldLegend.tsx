import type { ReactNode } from "react"
import { InfoTip } from "./InfoTip.tsx"

type Props = {
  // The input the label names; a group of tick boxes has none.
  htmlFor?: string
  label: string
  optional?: boolean
  description?: string
  // Badges that belong beside the label, such as "unknown".
  children?: ReactNode
  // A control at the far end in place of "optional", such as retry's on/off switch.
  end?: ReactNode
}

// A field's label with its info icon beside it and "optional" at the far end, one line for every input in the inspector.
export function FieldLegend({ htmlFor, label, optional, description, children, end }: Props) {
  return (
    <legend className="fieldset-legend w-full">
      <span className="flex min-w-0 items-center gap-1">
        {htmlFor ? <label htmlFor={htmlFor} className="truncate">{label}</label> : <span className="truncate">{label}</span>}
        <InfoTip label={label} text={description} />
        {children}
      </span>
      {end ?? (optional && <span className="font-normal opacity-50">optional</span>)}
    </legend>
  )
}
