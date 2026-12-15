import type { Reply } from "./ports"

// Header names arrive lowercased; an unset secret refuses everyone rather than letting everyone in.
export function checkSecret(headers: Record<string, string | undefined>, setting: unknown): Reply | undefined {
  const given = headers["x-fl0-secret"]
  if (typeof setting !== "string" || !setting || typeof given !== "string" || !equal(given, setting)) {
    return { status: 401, content: { error: "missing or wrong X-Fl0-Secret" } }
  }
  return undefined
}

// Constant time for a given length, without node:crypto, which the Apps-Engine runtime may not offer.
function equal(a: string, b: string) {
  let diff = a.length ^ b.length
  for (let i = 0; i < b.length; i++) diff |= (a.charCodeAt(i % (a.length || 1)) || 0) ^ b.charCodeAt(i)
  return diff === 0
}
