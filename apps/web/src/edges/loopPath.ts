// How far a self-loop runs out from the node's sides and below its bottom edge.
export const LOOP_REACH = 24
export const LOOP_DROP = 36

export type LoopPath = { path: string; labelX: number; labelY: number }

// Out of the right handle, down under the node, back up into the left handle, so the label sits below the node.
export function loopPath(source: { x: number; y: number }, target: { x: number; y: number }, bottom: number): LoopPath {
  const right = source.x + LOOP_REACH
  const left = target.x - LOOP_REACH
  const below = bottom + LOOP_DROP

  return {
    path: `M ${source.x} ${source.y} H ${right} V ${below} H ${left} V ${target.y} H ${target.x}`,
    labelX: (right + left) / 2,
    labelY: below,
  }
}
