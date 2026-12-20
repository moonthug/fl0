// The hidden line a keyed op leaves in what it posts; the closing --> stops key r:n:1 matching r:n:10.
export const marker = (key: string) => `<!-- fl0:${key} -->`

// Markdown hides an HTML comment, so readers see only the body.
export const withMarker = (body: string, key: string) => `${body}\n\n${marker(key)}`

export const hasMarker = (body: string | null | undefined, key: string) => Boolean(body?.includes(marker(key)))

// The text with every marker, and the blank line before it, taken out.
export const withoutMarkers = (text: string) => text.replace(/\n*<!-- fl0:[^>]*? -->/g, "")
