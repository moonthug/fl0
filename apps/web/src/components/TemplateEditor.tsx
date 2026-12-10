import { useEffect, useRef } from "react"
import { autocompletion, pickedCompletion, startCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete"
import { standardKeymap } from "@codemirror/commands"
import { Annotation, RangeSetBuilder, StateEffect, type Extension } from "@codemirror/state"
import { Decoration, EditorView, keymap, tooltips, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view"
import { isKnownRef, templateSpans } from "@fl0/graph"
import { openTemplate, suggest, type Suggestion, type TemplateContext } from "../lib/templateSuggest.ts"

type Props = {
  id: string
  label: string
  value: string
  context: TemplateContext
  invalid?: boolean
  tall?: boolean
  onChange(text: string): void
}

// Marks a change that came from the draft (an undo, another node's rename), so it isn't sent back as an edit.
const fromDraft = Annotation.define<boolean>()
// The Flow changed under the editor, so references to nodes must be checked again.
const recheck = StateEffect.define<null>()

// A CodeMirror prompt editor with {{…}} suggestions. It keeps no history of its own: the draft's undo covers it, one step per focus.
export function TemplateEditor({ id, label, value, context, invalid, tall, onChange }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  const latest = useRef({ context, onChange })
  latest.current = { context, onChange }

  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      doc: value,
      extensions: [
        keymap.of(standardKeymap),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ id, "aria-label": label, spellcheck: "false" }),
        autocompletion({ override: [completions(() => latest.current.context)], icons: false }),
        // On the body, so the inspector's later fields can't paint over the suggestions.
        tooltips({ parent: document.body }),
        marks(() => new Set(latest.current.context.flow.nodes.map(n => n.id))),
        EditorView.updateListener.of(u => {
          if (u.docChanged && !u.transactions.some(t => t.annotation(fromDraft))) latest.current.onChange(u.state.doc.toString())
        }),
        theme,
      ],
    })
    view.current = editor

    return () => editor.destroy()
  }, [id, label])

  useEffect(() => {
    const editor = view.current!
    const doc = editor.state.doc.toString()
    if (doc !== value) editor.dispatch({ changes: { from: 0, to: doc.length, insert: value }, annotations: fromDraft.of(true) })
  }, [value])

  useEffect(() => {
    view.current!.dispatch({ effects: recheck.of(null) })
  }, [context.flow.nodes])

  return <div ref={host} className={`textarea w-full p-0 ${tall ? "h-96" : "h-32"} ${invalid ? "textarea-error" : ""}`} aria-invalid={invalid} />
}

function completions(context: () => TemplateContext) {
  return (c: CompletionContext): CompletionResult | null => {
    const line = c.state.doc.lineAt(c.pos)
    const path = openTemplate(line.text.slice(0, c.pos - line.from))
    if (path === undefined) return null
    const { from, options } = suggest(context(), path)

    return { from: c.pos - path.length + from, options: options.map(toCompletion), validFor: /^[\w-]*$/ }
  }
}

// A field with fields of its own goes on with "." and asks again; a leaf closes the template.
function toCompletion(s: Suggestion): Completion {
  return {
    label: s.label,
    detail: s.detail,
    info: s.info,
    type: s.more ? "namespace" : "property",
    apply: (view, completion, from, to) => {
      const closed = /^\s*\}\}/.exec(view.state.sliceDoc(to, to + 8))
      const insert = s.label + (s.more ? "." : closed ? "" : "}}")
      const cursor = from + insert.length + (closed && !s.more ? closed[0].length : 0)
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: cursor }, annotations: pickedCompletion.of(completion), userEvent: "input.complete" })
      if (s.more) startCompletion(view)
    },
  }
}

const reference = Decoration.mark({ class: "cm-template" })
const unknown = Decoration.mark({ class: "cm-template cm-template-unknown", attributes: { title: "validateFlow rejects this reference: no such node" } })

function marks(nodeIds: () => ReadonlySet<string>): Extension {
  const build = (view: EditorView) => {
    const ids = nodeIds()
    const builder = new RangeSetBuilder<Decoration>()
    for (const span of templateSpans(view.state.doc.toString())) builder.add(span.from, span.to, isKnownRef(span.ref, ids) ? reference : unknown)

    return builder.finish()
  }

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = build(view)
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.transactions.some(t => t.effects.some(e => e.is(recheck)))) this.decorations = build(u.view)
      }
    },
    { decorations: v => v.decorations },
  )
}

// The host div is a daisyUI textarea, so CodeMirror stays transparent inside it and borrows the theme's colours for its own parts.
const theme = EditorView.theme({
  "&": { height: "100%", width: "100%", backgroundColor: "transparent", color: "var(--color-base-content)", fontSize: "0.75rem" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono, ui-monospace, monospace)", lineHeight: "1.5", overflow: "auto" },
  ".cm-content": { padding: "0.5rem 0.75rem", caretColor: "var(--color-base-content)" },
  ".cm-line": { padding: "0" },
  ".cm-template": {
    color: "var(--color-secondary)",
    backgroundColor: "color-mix(in oklab, var(--color-secondary) 15%, transparent)",
    borderRadius: "0.25rem",
  },
  ".cm-template-unknown": {
    color: "var(--color-error)",
    backgroundColor: "color-mix(in oklab, var(--color-error) 15%, transparent)",
    textDecoration: "underline wavy var(--color-error)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--color-base-200)",
    color: "var(--color-base-content)",
    border: "var(--border) solid var(--color-base-300)",
    borderRadius: "var(--radius-field)",
    overflow: "hidden",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-mono, ui-monospace, monospace)", fontSize: "0.75rem", maxHeight: "14rem" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "0.25rem 0.5rem" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--color-primary)", color: "var(--color-primary-content)" },
  ".cm-completionDetail": { marginLeft: "0.75rem", fontStyle: "normal", opacity: "0.6" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "700" },
  ".cm-tooltip.cm-completionInfo": { padding: "0.25rem 0.5rem", fontSize: "0.75rem", maxWidth: "16rem" },
}, { dark: true })
