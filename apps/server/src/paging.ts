import type { PageAsk } from "@fl0/db"

// Every paged list's default and largest page, so a client can't ask the server to send the whole history at once.
export const PAGE_DEFAULT = 50
export const PAGE_MAX = 200

// ?limit= and ?cursor=, read leniently as GET /api/logs always has: a bad limit is the default, a large one the maximum.
export function pageAsk(query: Record<string, string | undefined>): PageAsk {
  const n = query.limit ? Number(query.limit) : NaN
  const limit = Number.isSafeInteger(n) && n >= 1 ? Math.min(n, PAGE_MAX) : PAGE_DEFAULT

  return { limit, ...(query.cursor && { cursor: query.cursor }) }
}

// A comma-separated query value as a list, left out when empty.
export const listOf = (value: string | undefined): string[] | undefined => {
  const items = value?.split(",").map(s => s.trim()).filter(Boolean)

  return items?.length ? items : undefined
}
