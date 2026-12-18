import { ConfigError } from "./errors.ts"

const LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/

// NAME=value lines; a bad line is named by its number only, since its text may be a secret.
export function parseDotenv(text: string, file: string): Record<string, string> {
  const vars: Record<string, string> = {}

  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith("#")) return

    const match = LINE.exec(line)
    if (!match) throw new ConfigError(`${file} line ${i + 1}: expected NAME=value`)

    vars[match[1]!] = unquote(match[2]!)
  })

  return vars
}

function unquote(value: string): string {
  // A quoted value may be followed by a comment, which is not part of it.
  const quoted = /^(["'])(.*?)\1(?:\s+#.*)?$/.exec(value)
  if (quoted) return quoted[1] === '"' ? quoted[2]!.replace(/\\n/g, "\n") : quoted[2]!

  // An unquoted value ends at a comment, as in a shell.
  return value.replace(/\s+#.*$/, "")
}
