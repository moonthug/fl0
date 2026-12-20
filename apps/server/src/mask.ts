// The names fl0 treats as secrets, in fl0 config and in any text the canvas shows.
export const SECRET = /TOKEN|SECRET|PASSWORD|PASSPHRASE|API_KEY|PRIVATE_KEY|CREDENTIAL/

const ASSIGNED = /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSPHRASE|API_KEY|PRIVATE_KEY|CREDENTIAL)[A-Za-z0-9_]*)(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi
const SHAPES = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g

// Text with every secret it holds replaced by ****: a value given to a secret's name, or a token of a known shape.
export function maskSecrets(text: string): string {
  return text.replace(ASSIGNED, "$1$2****").replace(BEARER, "$1****").replace(SHAPES, "****")
}
