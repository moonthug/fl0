import { useEffect, useRef } from "react"
import { autocompletion, pickedCompletion, startCompletion, type Completion, type CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete"
import { standardKeymap } from "@codemirror/commands"
import { javascript } from "@codemirror/lang-javascript"
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language"
import { shell as shellMode } from "@codemirror/legacy-modes/mode/shell"
import { tags } from "@lezer/highlight"
import { Annotation, Compartment, Prec, RangeSetBuilder, StateEffect, type Extension } from "@codemirror/state"
import { Decoration, EditorView, keymap, placeholder, tooltips, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view"
import { expressionSpans, isKnownRef, TEMPLATE_ROOTS, templateSpans, type ExpressionSpan, type Shell } from "@fl0/graph"
import type { PlainSuggestions } from "../lib/commandSuggest.ts"
import { closesBraces, emptyTemplate, isKnownIn, openExpression, openTemplate, pinnedSkills, quoteName, skillQuery, suggest, type Suggestion, type TemplateContext } from "../lib/templateSuggest.ts"

type Props = {
  id: string
  label: string
  value: string
  context: TemplateContext
  invalid?: boolean
  tall?: boolean
  // "grow" starts one line high and grows with what is typed; "box" keeps the fixed height.
  size?: "box" | "grow"
  // Shown while the box is empty.
  hint?: string
  // "expression" edits JSONata: references are bare paths, and nothing adds braces.
  mode?: "template" | "expression"
  // More suggestions outside a {{…}}, given the text before the cursor and whether they were asked for.
  complete?(before: string, explicit: boolean): PlainSuggestions | undefined
  // The shell a script runs in, to highlight it as that language; unset, the text is plain.
  language?: Shell
  onChange(text: string): void
}

// Marks a change that came from the draft (an undo, another node's rename), so it isn't sent back as an edit.
const fromDraft = Annotation.define<boolean>()
// The Flow changed under the editor, so references to nodes must be checked again.
const recheck = StateEffect.define<null>()

export const DEFAULT_HINT = "{{ for values from the run, Ctrl+Space for suggestions"
// Follows a field's own example; a field without one gets the generic example in front.
export const EXPRESSION_TAIL = "JSONata · Ctrl+Space for values"
export const EXPRESSION_HINT = "JSONata, e.g. nodes.fix.output.files > 10 · Ctrl+Space for values"

// A CodeMirror prompt editor with {{…}} suggestions, or with bare-path ones for a JSONata expression. It keeps no history of its own: the draft's undo covers it, one step per focus.
export function TemplateEditor({ id, label, value, context, invalid, tall, size = "box", mode = "template", hint = mode === "expression" ? EXPRESSION_HINT : DEFAULT_HINT, complete, language, onChange }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  // Label and hint change without remounting, so a box keeps its focus when its neighbours change.
  const attributes = useRef(new Compartment())
  // The shell picker changes the language in place, so the script keeps its focus and undo.
  const syntax = useRef(new Compartment())
  const latest = useRef({ context, complete, onChange })
  latest.current = { context, complete, onChange }

  const expression = mode === "expression"

  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      doc: value,
      extensions: [
        Prec.high(keymap.of([
          { key: "Ctrl-Space", run: startCompletion },
          // macOS takes Ctrl+Space for switching input source.
          { key: "Alt-Space", run: startCompletion },
          { key: "Mod-i", run: startCompletion },
          ...(expression ? [] : [{ key: "Backspace", run: deleteEmptyTemplate }]),
        ])),
        keymap.of(standardKeymap),
        EditorView.lineWrapping,
        attributes.current.of(attributesOf(id, label, hint)),
        syntax.current.of(languageFor(language)),
        autocompletion({ override: expression ? [c => expressionPaths(latest.current.context, c)] : sources(() => latest.current), icons: false }),
        expression ? [] : autoClose,
        // On the body, so the inspector's later fields can't paint over the suggestions.
        tooltips({ parent: document.body }),
        // Highest, so a {{…}} inside a string or comment is still marked as a ref over the language's colour.
        Prec.highest(marks(() => {
          const { context } = latest.current
          const ids = new Set(context.flow.nodes.map(n => n.id))
          const doc = (text: string) => (expression ? expressionSpans(text, rootsOf(context)) : templateSpans(text))

          return { spans: doc, known: expression ? knownIn(context, ids) : span => isKnownIn(context, span.ref, ids), unknown: expression ? missingNode : () => (context.branch ? notInBranch : unknown) }
        })),
        EditorView.updateListener.of(u => {
          if (u.docChanged && !u.transactions.some(t => t.annotation(fromDraft))) latest.current.onChange(u.state.doc.toString())
        }),
        theme,
        size === "grow" ? grow : box,
      ],
    })
    view.current = editor

    return () => editor.destroy()
  }, [size, mode])

  useEffect(() => {
    view.current!.dispatch({ effects: attributes.current.reconfigure(attributesOf(id, label, hint)) })
  }, [id, label, hint])

  useEffect(() => {
    view.current!.dispatch({ effects: syntax.current.reconfigure(languageFor(language)) })
  }, [language])

  useEffect(() => {
    const editor = view.current!
    const doc = editor.state.doc.toString()
    if (doc !== value) editor.dispatch({ changes: { from: 0, to: doc.length, insert: value }, annotations: fromDraft.of(true) })
  }, [value])

  useEffect(() => {
    view.current!.dispatch({ effects: recheck.of(null) })
  }, [context.flow.nodes])

  const height = size === "grow" ? "min-h-0 h-auto" : tall ? "h-96" : "h-32"

  return <div ref={host} className={`textarea w-full p-0 ${height} ${invalid ? "textarea-error" : ""}`} aria-invalid={invalid} />
}

function attributesOf(id: string, label: string, hint: string): Extension {
  return [EditorView.contentAttributes.of({ id, "aria-label": label, spellcheck: "false" }), placeholder(hint)]
}

const shellLanguage = StreamLanguage.define(shellMode)

// Colours from the theme (app.css), as classes rather than inline styles so they follow it.
const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.operatorKeyword, tags.self, tags.null, tags.bool], color: "var(--color-syntax-keyword)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--color-syntax-string)" },
  { tag: [tags.number, tags.atom], color: "var(--color-syntax-number)" },
  { tag: [tags.typeName, tags.className], color: "var(--color-syntax-type)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--color-syntax-comment)", fontStyle: "italic" },
  { tag: tags.variableName, color: "var(--color-base-content)" },
])

function languageFor(shell: Shell | undefined): Extension {
  if (!shell) return []
  const lang = shell === "sh" || shell === "bash" ? shellLanguage : javascript({ typescript: shell === "ts" })

  return [lang, syntaxHighlighting(highlight)]
}

type Sources = { context: TemplateContext; complete?: Props["complete"] }

function sources(latest: () => Sources): CompletionSource[] {
  const before = (c: CompletionContext) => c.state.sliceDoc(0, c.pos)

  return [
    c => paths(latest().context, c),
    c => (!c.explicit || openTemplate(before(c)) !== undefined ? null : { from: c.pos, options: suggest(latest().context, "").options.map(wholeTemplate) }),
    c => skills(latest().context, c),
    c => plain(latest().complete?.(before(c), c.explicit), c),
  ]
}

function paths(context: TemplateContext, c: CompletionContext): CompletionResult | null {
  const line = c.state.doc.lineAt(c.pos)
  const path = openTemplate(line.text.slice(0, c.pos - line.from))
  if (path === undefined) return null
  const { from, options } = suggest(context, path)

  return { from: c.pos - path.length + from, options: options.map(toCompletion), validFor: /^[\w-]*$/ }
}

// In JSONata a path is bare: typed after a root's "." or asked for, it offers what the templates would.
function expressionPaths(context: TemplateContext, c: CompletionContext): CompletionResult | null {
  const names = openExpression(c.state.sliceDoc(0, c.pos), rootsOf(context))
  if (names === undefined || (!c.explicit && names.length < 2)) return null

  return { from: c.pos - names.at(-1)!.length, options: suggest(context, names).options.map(bareCompletion), validFor: /^\w*$/ }
}

// An edge's `when` also reads `output`, what its source finished with.
const rootsOf = (context: TemplateContext): readonly string[] => (context.output ? [...TEMPLATE_ROOTS, "output"] : TEMPLATE_ROOTS)

// A reference to a node must name one that exists; `output` is there whenever the box offers it.
function knownIn(context: TemplateContext, ids: ReadonlySet<string>) {
  return (span: ExpressionSpan) => span.segments[0] === "output" || isKnownRef(span.ref, ids)
}

// A name goes in as JSONata reads it; one with fields of its own goes on with "." and asks again.
function bareCompletion(s: Suggestion): Completion {
  return {
    label: s.label,
    detail: s.detail,
    info: s.info,
    type: s.more ? "namespace" : "property",
    apply: (view, completion, from, to) => {
      const insert = quoteName(s.label) + (s.more ? "." : "")
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, annotations: pickedCompletion.of(completion), userEvent: "input.complete" })
      if (s.more) startCompletion(view)
    },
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

// Asked for outside a template, a root opens a whole {{root.}} and goes on to its fields; one without fields, such as index, is whole as it is.
function wholeTemplate(s: Suggestion): Completion {
  return {
    label: `{{${s.label}`,
    detail: s.detail,
    info: s.info,
    type: s.more ? "namespace" : "property",
    apply: (view, completion, from, to) => {
      const open = `{{${s.label}${s.more ? "." : ""}`
      const cursor = from + open.length + (s.more ? 0 : 2)
      view.dispatch({ changes: { from, to, insert: `${open}}}` }, selection: { anchor: cursor }, annotations: pickedCompletion.of(completion), userEvent: "input.complete" })
      if (s.more) startCompletion(view)
    },
  }
}

// fl0 hands pinned skills to the agent by name, so "/" offers them and inserts the name as prose for the prompt to point at.
function skills(context: TemplateContext, c: CompletionContext): CompletionResult | null {
  const names = pinnedSkills(context)
  const line = c.state.doc.lineAt(c.pos)
  const query = skillQuery(line.text.slice(0, c.pos - line.from))
  if (!names.length || !query) return null

  return {
    from: line.from + query.from,
    options: names.map(name => ({ label: `/${name}`, detail: "skill", info: `Pinned on this node: the agent can load it by the name "${name}"`, apply: name, type: "keyword" })),
    validFor: /^\/[\w:-]*$/,
  }
}

function plain(found: PlainSuggestions | undefined, c: CompletionContext): CompletionResult | null {
  if (!found) return null

  return { from: found.from, options: found.options.map(o => ({ ...o, type: "variable" })), validFor: /^[$\w{-]*$/ }
}

// Typing "{{" closes it and leaves the cursor inside, then offers what can go there.
const autoClose = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== "{" || from !== to) return false
  if (!closesBraces(view.state.sliceDoc(0, from), view.state.sliceDoc(to))) return false
  view.dispatch({ changes: { from, to, insert: "{}}" }, selection: { anchor: from + 1 }, userEvent: "input.type" })
  startCompletion(view)

  return true
})

function deleteEmptyTemplate(view: EditorView): boolean {
  const { head, empty } = view.state.selection.main
  if (!empty) return false
  const around = emptyTemplate(view.state.sliceDoc(0, head), view.state.sliceDoc(head))
  if (!around) return false
  view.dispatch({ changes: { from: head - around.back, to: head + around.ahead }, userEvent: "delete.backward" })

  return true
}

const reference = Decoration.mark({ class: "cm-template" })
const unknown = Decoration.mark({ class: "cm-template cm-template-unknown", attributes: { title: "validateFlow rejects this reference: no such node" } })
const notInBranch = Decoration.mark({ class: "cm-template cm-template-unknown", attributes: { title: "The branch is named before any node runs, so it reads only {{trigger.…}} and {{run.id}}" } })
// JSONata reads a missing node as nothing rather than failing, so the mark says what it reads, not what validation does.
const missingNode = (ref: string) => Decoration.mark({ class: "cm-template cm-template-unknown", attributes: { title: `No node ${ref.split(".")[1]} in this Flow, so this reads nothing` } })

type Span = { from: number; to: number; ref: string }
type Marking<S extends Span> = { spans(text: string): S[]; known(span: S): boolean; unknown(ref: string): Decoration }

// Asked for afresh on each build, so a rename or a new node in the Flow shows at once.
function marks<S extends Span>(marking: () => Marking<S>): Extension {
  const build = (view: EditorView) => {
    const { spans, known, unknown } = marking()
    const builder = new RangeSetBuilder<Decoration>()
    for (const span of spans(view.state.doc.toString())) builder.add(span.from, span.to, known(span) ? reference : unknown(span.ref))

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

// "box" fills the fixed-height host; "grow" is as tall as its text, up to 16rem, then scrolls.
const box = EditorView.theme({ "&": { height: "100%" } })
const grow = EditorView.theme({
  "&": { height: "auto" },
  ".cm-scroller": { maxHeight: "16rem" },
  ".cm-content": { padding: "0.3125rem 0.5rem" },
})

// The host div is a daisyUI textarea, so CodeMirror stays transparent inside it and borrows the theme's colours for its own parts.
const theme = EditorView.theme({
  "&": { width: "100%", backgroundColor: "transparent", color: "var(--color-base-content)", fontSize: "0.75rem" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono, ui-monospace, monospace)", lineHeight: "1.5", overflow: "auto" },
  ".cm-content": { padding: "0.5rem 0.75rem", caretColor: "var(--color-base-content)" },
  ".cm-line": { padding: "0" },
  ".cm-placeholder": { color: "var(--color-base-content)", opacity: "0.4" },
  ".cm-template": {
    color: "var(--color-secondary)",
    backgroundColor: "color-mix(in oklab, var(--color-secondary) 15%, transparent)",
    borderRadius: "0.25rem",
  },
  // The ref wraps the language's token spans, so they take its colour rather than a string's or comment's.
  ".cm-template *": { color: "inherit", fontStyle: "normal" },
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
  },
  // The info panel sits beside the list, outside its box, so only the list clips to the rounded corners.
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { borderRadius: "inherit", fontFamily: "var(--font-mono, ui-monospace, monospace)", fontSize: "0.75rem", maxHeight: "14rem" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "0.25rem 0.5rem" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--color-primary)", color: "var(--color-primary-content)" },
  ".cm-completionDetail": { marginLeft: "0.75rem", fontStyle: "normal", opacity: "0.6" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "700" },
  ".cm-tooltip.cm-completionInfo": { padding: "0.25rem 0.5rem", fontSize: "0.75rem", maxWidth: "16rem" },
}, { dark: true })
