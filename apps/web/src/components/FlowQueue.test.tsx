import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { QueueList } from "./FlowQueue.tsx"

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()

describe("QueueList", () => {
  const html = renderToStaticMarkup(
    <QueueList
      flowId="ticket-to-pr"
      answer={{
        queue: {
          ready: [{ key: "PROJ-12", title: "Add retry to the importer" }, { key: "PROJ-15", title: "Show the import progress", url: "https://plan.example.com/browse/PROJ-15" }],
          skipped: [
            { key: "PROJ-16", title: "Cancel an import", hold: { kind: "blocked", by: [{ key: "PROJ-15", url: "https://plan.example.com/browse/PROJ-15" }, { key: "PROJ-14" }] } },
            { key: "PROJ-9", title: "Old idea", hold: { kind: "label", label: "parked" } },
          ],
        },
      }}
    />,
  )

  it("lists the ready tickets numbered in queue order, then the held ones", () => {
    expect(text(html)).toMatch(/^Up next 1 PROJ-12 Add retry to the importer 2 PROJ-15 Show the import progress .*PROJ-16 Cancel an import .*PROJ-9 Old idea/)
  })

  it("marks a blocked ticket with a lock and a badge whose blockers' keys link to them", () => {
    expect(html).toContain("🔒")
    expect(text(html)).toContain("blocked by PROJ-15 PROJ-14")
    expect(html).toContain('href="https://plan.example.com/browse/PROJ-15"')
    // A blocker the board gave no address for links to its Logs in fl0.
    expect(html).toContain('href="#/runs?flow=ticket-to-pr&amp;q=PROJ-14"')
  })

  it("marks a ticket a label holds with a pause and a badge of the label", () => {
    expect(html).toContain("⏸")
    expect(html).toMatch(/badge[^"]*">parked</)
  })

  it("says the queue is empty when nothing is in it", () => {
    expect(text(renderToStaticMarkup(<QueueList flowId="f" answer={{ queue: { ready: [], skipped: [] } }} />))).toBe("Up next Queue empty")
  })

  it("shows a board it can't read as an error in place", () => {
    const failed = renderToStaticMarkup(<QueueList flowId="f" answer={{ error: "itsaplan get_project failed (502)" }} />)
    expect(text(failed)).toBe("Up next itsaplan get_project failed (502)")
    expect(failed).toContain("text-error")
  })

  it("shows nothing for a Flow no queue starts", () => {
    expect(renderToStaticMarkup(<QueueList flowId="f" answer={{ queue: null }} />)).toBe("")
  })
})
