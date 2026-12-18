// A suggestion that inserts its label as it is, replacing from `from` in the text before the cursor.
export type Plain = { label: string; detail?: string; info?: string }
export type PlainSuggestions = { from: number; options: Plain[] }

const SHELLS = new Set(["sh", "bash", "zsh"])

// Only the programs this repo's own Flows run.
export const PROGRAMS: Plain[] = [
  { label: "sh", detail: "shell", info: "Runs the script after -c; later arguments are its $0, $1, $2…, so template values never reach the shell as code" },
  { label: "pnpm", detail: "package manager", info: "Runs a script of the worked repo, such as pnpm test" },
  { label: "git", detail: "version control", info: "Works on the Run's checkout" },
  { label: "gh", detail: "GitHub CLI", info: "Talks to GitHub as whoever is logged in to gh" },
  { label: "node", detail: "JavaScript", info: "Runs a script with Node.js" },
]

// What the engine's runCommand adds to the inherited environment (draftCommitEnv, then its own).
export const ENV: Plain[] = [
  { label: "FL0_RUN_ID", detail: "string", info: "This Run's id" },
  { label: "FORCE_COLOR", detail: "\"0\"", info: "Set to 0, so tools log plain text without colour codes" },
  { label: "GIT_CONFIG_COUNT", detail: "number", info: "With its GIT_CONFIG_KEY_n and GIT_CONFIG_VALUE_n, turns off commit and tag signing, so run commits are drafts" },
]

// Where an `sh -c` command keeps its script, and which later argument is each $n.
export type ShellRoles = { script: number; positional: (index: number) => number | undefined }

// `sh -c script $0 $1…`, also with options before -c such as `bash -e -c` or `sh -ec`.
export function shellRoles(items: string[]): ShellRoles | undefined {
  const program = items[0]?.split("/").at(-1)
  if (!program || !SHELLS.has(program)) return undefined

  for (let i = 1; i < items.length; i++) {
    const option = items[i]!
    if (!/^-[A-Za-z]+$/.test(option)) return undefined
    if (option.includes("c")) {
      const script = i + 1

      return { script, positional: index => (index > script ? index - script - 1 : undefined) }
    }
  }

  return undefined
}

// What a command's argument `index` may be completed with at the cursor, outside a {{…}}.
export function commandSuggest(items: string[], index: number, before: string, explicit: boolean): PlainSuggestions | undefined {
  if (insideTemplate(before)) return undefined
  if (index === 0) return programs(before, explicit)

  const roles = shellRoles(items)
  if (roles?.script !== index) return undefined

  return variables(before, explicit, items, roles)
}

function programs(before: string, explicit: boolean): PlainSuggestions | undefined {
  if (!/^[\w-]*$/.test(before) || (!before && !explicit)) return undefined

  return { from: 0, options: PROGRAMS }
}

// $1…$n for the arguments that follow the script, and the environment, after a "$" or "${".
function variables(before: string, explicit: boolean, items: string[], roles: ShellRoles): PlainSuggestions | undefined {
  const typed = /\$\{?\w*$/.exec(before)
  if (!typed && !explicit) return undefined

  const braced = typed?.[0].startsWith("${") ?? false
  const wrap = (name: string) => (braced ? `\${${name}}` : `$${name}`)
  const positional = items.flatMap((text, i) => {
    const n = roles.positional(i)

    // $0 is the script's name, not a value it is meant to read.
    return n ? [{ label: wrap(String(n)), detail: short(text), info: `Argument ${i} of the command, passed to the script as $${n}: ${text || "(empty)"}` }] : []
  })

  return { from: typed?.index ?? before.length, options: [...positional, ...ENV.map(e => ({ ...e, label: wrap(e.label) }))] }
}

// After an unclosed "{{", whatever is typed belongs to the template, even where it isn't a valid path yet.
const insideTemplate = (before: string) => before.lastIndexOf("{{") > before.lastIndexOf("}}")

// The list stays narrow; the side panel has the whole text.
const short = (text: string) => (!text ? "(empty)" : text.length > 32 ? `${text.slice(0, 31)}…` : text)
