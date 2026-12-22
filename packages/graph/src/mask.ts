// The names fl0 treats as secrets, in fl0 config and in any text the canvas shows.
export const SECRET = /TOKEN|SECRET|PASSWORD|PASSPHRASE|API_KEY|PRIVATE_KEY|CREDENTIAL/

// Upper case only, as a variable's name is, so prose such as "input tokens: 182000" is left alone; a JSON key's closing quote is allowed.
const ASSIGNED = /\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSPHRASE|API_KEY|PRIVATE_KEY|CREDENTIAL)[A-Z0-9_]*)(["']?\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/g
const SHAPES = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g

// Text with every secret it holds replaced by ****: a value given to a secret's name, a token of a known shape,
// or one of values, the secrets' own values as Fl0Config.secretValues gives them, wherever they appear bare.
export function maskSecrets(text: string, values: readonly string[] = []): string {
  const shaped = text.replace(ASSIGNED, "$1$2****").replace(BEARER, "$1****").replace(SHAPES, "****")

  // Longest first, so a value that holds another is masked whole.
  return [...values].filter(Boolean).sort((a, b) => b.length - a.length).reduce((out, value) => out.split(value).join("****"), shaped)
}

// Every string inside a value masked, such as a Run's events, so the JSON it is sent as stays whole.
export function maskDeep<T>(value: T, mask: (text: string) => string): T {
  if (typeof value === "string") return mask(value) as T
  if (Array.isArray(value)) return value.map(v => maskDeep(v, mask)) as T
  // A field named as a secret, such as an Adapter's password, is hidden whatever its value.
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === "string" && SECRET.test(snakeUpper(k)) ? "****" : maskDeep(v, mask)])) as T
  }

  return value
}

// apiToken and api_token both read as API_TOKEN, so a camelCase key is judged as a variable's name would be.
export const snakeUpper = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase()
