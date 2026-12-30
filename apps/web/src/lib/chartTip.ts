export type Figure = { name: string; value: string; color?: string }

export type Tip = {
  title: string
  // The colour of the mark pointed at, when it stands for one thing.
  color?: string
  // Said small, across from the title.
  aside?: string
  // A line of its own under the title, such as a Run's ticket.
  note?: string
  // Each list is a section, with a line between it and the next.
  figures: Figure[][]
  // Ready-made HTML for a last section; whoever makes it escapes it.
  extra?: string
  hint?: string
}

const escaped = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

const dot = (color?: string) => (color ? `<span class="size-2 shrink-0 rounded-xs" style="background:${color}"></span>` : "")

const figure = ({ name, value, color }: Figure) =>
  `<div class="flex items-center gap-2">${dot(color)}<span class="text-base-content/70">${escaped(name)}</span><b class="ml-auto pl-6 tabular-nums">${escaped(value)}</b></div>`

// The one pop-over every chart shows, in sections. Its text is escaped, as names and reasons come from Flows and Runs.
export function tip({ title, color, aside, note, figures, extra, hint }: Tip): string {
  const head = `<div class="px-4 py-2.5">
    <div class="flex items-center gap-2">${dot(color)}<b class="max-w-72 text-sm whitespace-normal">${escaped(title)}</b>${aside ? `<span class="ml-auto pl-6 text-base-content/70">${escaped(aside)}</span>` : ""}</div>
    ${note ? `<div class="mt-0.5 max-w-72 whitespace-normal text-base-content/70">${escaped(note)}</div>` : ""}
  </div>`
  const sections = figures.filter(f => f.length).map(f => `<div class="flex flex-col gap-1.5 px-4 py-3">${f.map(figure).join("")}</div>`)

  return `<div class="min-w-52 divide-y divide-base-300 text-[13px] whitespace-nowrap">${[
    head,
    ...sections,
    ...(extra ? [`<div class="px-4 py-3">${extra}</div>`] : []),
    ...(hint ? [`<div class="px-4 py-2 text-[11px] text-base-content/60">${escaped(hint)}</div>`] : []),
  ].join("")}</div>`
}
