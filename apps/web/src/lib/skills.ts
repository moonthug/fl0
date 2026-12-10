// What GET /api/skills answers, mirrored here so the web app needn't import the engine.
export type SkillInfo = { name: string; source: "repo" | "library"; description?: string; overrides: boolean }

export type SkillRow = SkillInfo & { pinned: boolean; missing: false } | { name: string; pinned: true; missing: true }

// Every listed skill in the server's order, then pinned names it doesn't know, so a removed skill stays visible until unpinned.
export function skillRows(available: SkillInfo[], pinned: string[]): SkillRow[] {
  const known = new Set(available.map(s => s.name))

  return [
    ...available.map(s => ({ ...s, pinned: pinned.includes(s.name), missing: false as const })),
    ...[...new Set(pinned)].filter(name => !known.has(name)).map(name => ({ name, pinned: true as const, missing: true as const })),
  ]
}

// Keeps the order the skills were pinned in, so toggling one doesn't reshuffle the saved file.
export function setPinned(pinned: string[], name: string, on: boolean): string[] {
  if (on) return pinned.includes(name) ? pinned : [...pinned, name]

  return pinned.filter(p => p !== name)
}
