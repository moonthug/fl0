import type { Stamped } from "@fl0/engine"
import { maskSecrets } from "../mask.ts"

const SOMEONE = "a person"
// Ends in letters, so a package such as vitest@5.1.2 is left alone, as is git@ in a clone URL; lengths are bounded so a long line stays quick.
const EMAIL = /(?<![\w.+-])(?!git@)[\w.+-]{1,64}@(?:[\w-]{1,63}\.){1,8}[a-z]{2,24}\b/gi
// "Sam Lee <sam@example.com>", as git writes an author; the name goes with the address.
const AUTHOR = /(?<![\p{L}\p{N}])(?:\p{Lu}[\p{L}'’.-]{0,40}[ \t]{1,3}){0,5}[\p{L}\p{N}_.'’[\]-]{1,64}[ \t]{0,3}<[^<>\s@]{1,64}@[^<>\s]{1,255}>/gu
// The login ends the line wherever fl0 writes this, so the rest of the line goes with it.
const STOPPED = /\bstopped by\b[^\n]*/g

// Keys whose text value names someone: in a trigger's payload, a store Node's args or output, or an event.
const PERSON = new Set(["by", "author", "actor", "sender", "assignee", "delegate", "member", "mergedby", "reviewer", "login", "username"])
// What fl0 itself writes under those keys, and roles a Flow names; none is a person.
const NOBODY = new Set(["", "ui", "canvas", "someone", "fl0", "fl0.yaml", "assignee", "delegate"])
const isName = (text: string) => text.length <= 60 && !NOBODY.has(text.toLowerCase()) && !text.startsWith("Flow ") && !/[{\n]/.test(text)

// Every name found under a key that holds one, however deep.
export function namesIn(value: unknown, names = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) namesIn(v, names)
  else if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      if (typeof v !== "string") namesIn(v, names)
      else if (PERSON.has(key.toLowerCase()) && isName(v.trim())) names.add(v.trim())
    }
  }

  return names
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// Hides secrets, email addresses, who stopped a Run, and the names given, in free text about to leave the adapter.
export function redactor(names: Iterable<string> = [], secrets: readonly string[] = []): (text: string) => string {
  // Longest first, so "sam lee" isn't left as "a person lee".
  const known = [...names].sort((a, b) => b.length - a.length).map(escaped)
  const named = known.length ? new RegExp(`(?<![\\p{L}\\p{N}_])@?(?:${known.join("|")})(?![\\p{L}\\p{N}_])`, "giu") : undefined

  return text => {
    const anonymous = maskSecrets(text, secrets).replace(AUTHOR, SOMEONE).replace(EMAIL, SOMEONE).replace(STOPPED, `stopped by ${SOMEONE}`)

    return named ? anonymous.replace(named, SOMEONE) : anonymous
  }
}

export const redactorFor = (events: Stamped[], secrets: readonly string[]) => redactor(namesIn(events), secrets)
