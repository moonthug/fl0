import { readCommand, scriptArgv, SHELLS, type Shell } from "@fl0/graph"
import type { TemplateContext } from "../lib/templateSuggest.ts"
import { CommandEditor } from "./CommandEditor.tsx"
import { TemplateEditor } from "./TemplateEditor.tsx"

export type Command = { shell?: Shell; script?: string; cmd?: string[] }

type Props = {
  id: string
  command: Command
  context: TemplateContext
  error?: string
  // Takes the fields to set; one set to undefined is dropped, so a node never has both forms.
  change(patch: Command): void
}

const HINT = "git push origin {{run.branch}}\n\nEach {{…}} reaches the script as its own argument, never as code."

// A script or gate node's command: a shell and a script, or a program with no shell, one box per argument.
export function ScriptEditor({ id, command, context, error, change }: Props) {
  const { shell } = command

  // Switching keeps what runs where it can: a script becomes its argv, and an argv reads back as a script only when it runs the same.
  function pick(next: string) {
    if (next === (shell ?? "")) return
    if (!next) return change({ cmd: shell ? scriptArgv(shell, command.script ?? "") : ["true"], shell: undefined, script: undefined })
    const read = command.cmd ? readCommand(command.cmd) : null
    const script = shell ? command.script ?? "" : read?.shell === next ? read.script : ""
    change({ shell: next as Shell, script, cmd: undefined })
  }

  return (
    <div className="flex flex-col gap-1">
      <select id={id} aria-label="Shell" className="select select-sm w-full" value={shell ?? ""} onChange={e => pick(e.target.value)}>
        {SHELLS.map(s => <option key={s} value={s}>{s}</option>)}
        <option value="">Program (no shell)</option>
      </select>
      {shell
        ? <TemplateEditor id={`${id}-script`} label="Script" value={command.script ?? ""} context={context} invalid={!!error} size="box" hint={HINT} language={shell} onChange={script => change({ script })} />
        : <CommandEditor id={`${id}-cmd`} items={command.cmd ?? []} error={error} context={context} change={cmd => change({ cmd })} />}
    </div>
  )
}
