import type { CliCommand } from "./command.ts"

// The command someone most likely meant: one that lists the word they typed, else the nearest name by spelling.
export function nearest(typed: string, commands: Pick<CliCommand, "name" | "similar">[]): string | undefined {
  const word = typed.toLowerCase()
  const listed = commands.find(c => c.similar?.includes(word))
  if (listed) return listed.name

  const [best] = commands.map(c => ({ name: c.name, distance: distance(word, c.name) })).sort((a, b) => a.distance - b.distance)
  // A word that would need every letter changed is close to nothing, however short it is.
  const close = best && best.distance < word.length && best.distance <= Math.max(2, Math.floor(word.length / 2))

  return close ? best.name : undefined
}

// Levenshtein distance: the fewest single-letter edits that turn a into b.
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }

  return row[b.length]!
}
