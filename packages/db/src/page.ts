// One page of a list, newest first; next resumes after its last item and is left out on the last page.
export type Page<T> = { items: T[]; next?: string }

// How much of a list to read, and where the page before it ended.
export type PageAsk = { limit: number; cursor?: string }

// A cursor this store did not hand out, or one for another list.
export class BadCursor extends Error {
  constructor(readonly cursor: string) {
    super(`"${cursor}" is not a cursor from this list`)
  }
}

// Opaque to callers, so the key a cursor holds can change without breaking a client that only passes it back.
export const encodeCursor = (key: Record<string, unknown>): string => Buffer.from(JSON.stringify(key)).toString("base64url")

// The key a cursor holds, checked by the list that reads it.
export function decodeCursor<T>(cursor: string, valid: (key: Record<string, unknown>) => key is Record<string, unknown> & T): T {
  let key: unknown
  try {
    key = JSON.parse(Buffer.from(cursor, "base64url").toString())
  } catch {
    throw new BadCursor(cursor)
  }
  if (typeof key !== "object" || key === null || Array.isArray(key) || !valid(key as Record<string, unknown>)) throw new BadCursor(cursor)

  return key as T
}

// A page from rows read one past the limit: the extra row only says there is more.
export function pageOf<R, T>(rows: R[], limit: number, item: (row: R) => T, cursorAfter: (row: R) => string): Page<T> {
  const items = rows.slice(0, limit)
  const more = rows.length > limit && items.length > 0

  return { items: items.map(item), ...(more && { next: cursorAfter(items.at(-1)!) }) }
}

export const isWhole = (value: unknown): value is number => Number.isSafeInteger(value)
