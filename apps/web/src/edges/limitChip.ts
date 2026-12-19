import { Position } from "@xyflow/react"
import type { Point } from "./bendPath.ts"

// How far along the edge, from where it leaves its source, the limit chip's centre sits.
export const CHIP_OFFSET = 14

const STEP: Record<Position, Point> = {
  [Position.Right]: { x: 1, y: 0 },
  [Position.Left]: { x: -1, y: 0 },
  [Position.Bottom]: { x: 0, y: 1 },
  [Position.Top]: { x: 0, y: -1 },
}

// A bent edge first runs to its first point, so the chip heads there; otherwise it leaves square from its side.
export function chipAt(source: Point, position: Position, towards?: Point): Point {
  const dx = towards ? towards.x - source.x : 0
  const dy = towards ? towards.y - source.y : 0
  const length = Math.hypot(dx, dy)
  const step = length > 0 ? { x: dx / length, y: dy / length } : STEP[position]

  return { x: round(source.x + step.x * CHIP_OFFSET), y: round(source.y + step.y * CHIP_OFFSET) }
}

const round = (n: number) => Math.round(n * 1000) / 1000
