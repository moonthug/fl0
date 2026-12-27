import { EdgeLabelRenderer } from "@xyflow/react"
import type { EdgeData } from "../lib/toFlow.ts"
import type { Point } from "./bendPath.ts"

// Its drawn size, h-5 by w-11.
export const CHIP = { width: 44, height: 20 }

// Full class strings, so Tailwind sees them whole; each line is its edge's colour token from app.css.
const LINE: Record<NonNullable<EdgeData["kind"]>, string> = {
  out: "border-[color:var(--edge)]",
  branch: "border-[color:var(--edge)]",
  timeout: "border-[color:var(--state-wait)]",
  failure: "border-[color:var(--state-fail)]",
}

// An edge's limit, `↺ n`, on the line just past its source, so it reads with the port it limits.
export function LimitChip({ at, limit, kind = "out" }: { at: Point; limit: number; kind?: EdgeData["kind"] }) {
  return (
    <EdgeLabelRenderer>
      <div
        className={`limit-chip pointer-events-none absolute left-0 top-0 flex h-5 w-11 items-center justify-center rounded-[10px] border bg-[#1d1d22] text-[11px] leading-none font-semibold text-[color:var(--select-ring)] ${LINE[kind]}`}
        style={{ transform: `translate(-50%, -50%) translate(${at.x}px, ${at.y}px)` }}
      >
        ↺ {limit}
      </div>
    </EdgeLabelRenderer>
  )
}
