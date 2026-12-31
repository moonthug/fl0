// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Flow, FlowNode, OutputCatalog } from "@fl0/graph"
import { emptyFlow } from "../lib/draft.ts"
import { Inspector } from "./Inspector.tsx"

// So act() flushes React's work in this test environment.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const catalog: OutputCatalog = {
  github: {
    ops: { comment: {} },
    triggers: { "pr.comment": {}, "main.pushed": {} },
    triggerConfigs: {
      "pr.comment": {
        type: "object",
        properties: {
          repo: { type: "string", description: "The repository to watch, as owner/name.", examples: ["acme/widgets"] },
          bots: { type: ["boolean", "string"] },
          kind: { type: "string", enum: ["issue", "review"] },
        },
        required: ["repo"],
      },
    },
  },
  itsaplan: { ops: {}, triggers: { "issue.ready": {} } },
  rocketchat: { ops: { reply: {} }, triggers: {} },
}

vi.mock("../lib/api.ts", () => ({
  api: { catalog: async () => catalog, skills: async () => [], channels: async () => ({ ui: {} }), runs: async () => [] },
}))

const trigger: FlowNode = {
  id: "t", type: "trigger", label: "T", x: 0, y: 0, join: "any", source: "adapter", adapter: "github", event: "pr.comment", config: { repo: "a/b", old: "kept" },
}
const script: FlowNode = { id: "s", type: "script", label: "S", x: 300, y: 0, join: "any", cmd: ["true"], timeoutSec: 600 }

const updateNode = vi.fn()
let host: HTMLElement
let render: (node: FlowNode) => Promise<void>
let unmount = () => {}
beforeEach(() => {
  updateNode.mockReset()
  host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const noop = () => {}
  render = node => act(async () => root.render(
    <Inspector flow={{ ...emptyFlow(), nodes: [node] } as Flow} issues={[]} selection={{ kind: "node", id: node.id }} flowIds={[]} updateFlow={noop} updateNode={updateNode} updateEdge={noop} onSelect={noop} onClose={noop} />,
  ))
  unmount = () => {
    act(() => root.unmount())
    host.remove()
  }
})
afterEach(() => unmount())

const select = (id: string) => host.querySelector<HTMLSelectElement>(`#${CSS.escape(id)}`)!
const options = (el: HTMLSelectElement) => [...el.options].map(o => o.value)
// React reads a change from the element's own value setter, so set it as the browser would.
async function type(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }))
  })
}

// The adapter is a listbox of its own, so its icons can be drawn: open it and read its choices.
async function adapterChoices(): Promise<string[]> {
  await act(async () => host.querySelector<HTMLElement>("#field-adapter")!.click())

  return [...host.querySelectorAll<HTMLElement>("[role=option]")].map(o => o.dataset.value!)
}

describe("a trigger node with a catalog", () => {
  it("picks the adapter from those with triggers and the event from that adapter's", async () => {
    await render(trigger)

    expect(await adapterChoices()).toEqual(["", "github", "itsaplan"])
    expect(host.querySelector("#field-adapter")!.textContent).toBe("github")
    // Each adapter is drawn with an icon; the empty choice has none.
    expect([...host.querySelectorAll("[role=option]")].map(o => !!o.querySelector("svg"))).toEqual([false, true, true])
    expect(options(select("field-event"))).toEqual(["", "pr.comment", "main.pushed"])
    expect(select("field-event").value).toBe("pr.comment")
  })

  it("clears the event when the new adapter doesn't have it", async () => {
    await render(trigger)
    await adapterChoices()
    await act(async () => host.querySelector<HTMLElement>('[role=option][data-value="itsaplan"]')!.click())

    expect(updateNode).toHaveBeenCalledWith("t", { adapter: "itsaplan", event: undefined })
  })

  it("gives each config key a field, and keeps a key the schema doesn't know", async () => {
    await render(trigger)

    expect(host.querySelector<HTMLInputElement>("#field-config-repo")!.value).toBe("a/b")
    expect(options(select("field-config-bots"))).toEqual(["", "true", "false"])
    expect(options(select("field-config-kind"))).toEqual(["", "issue", "review"])
    expect(host.querySelector<HTMLInputElement>("#field-config-old")!.value).toBe("kept")

    await type(select("field-config-kind"), "review")
    expect(updateNode).toHaveBeenLastCalledWith("t", { config: { repo: "a/b", old: "kept", kind: "review" } })
    await type(host.querySelector<HTMLInputElement>("#field-config-repo")!, "")
    expect(updateNode).toHaveBeenLastCalledWith("t", { config: { old: "kept" } })
  })

  it("hides cron for an adapter source, and the adapter's fields for a cron one", async () => {
    await render(trigger)
    expect(host.querySelector("#field-cron")).toBeNull()

    await render({ ...trigger, source: "cron", cron: "0 * * * *" } as FlowNode)
    expect(host.querySelector("#field-cron")).not.toBeNull()
    expect(host.querySelector("#field-adapter")).toBeNull()
    expect(host.querySelector("#field-config-repo")).toBeNull()
  })
})

describe("an info button", () => {
  it("opens a popover with the field's description, and Escape closes it", async () => {
    await render(trigger)
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="About Repo"]')!
    expect(button).not.toBeNull()
    expect(document.querySelector('[role="tooltip"]')).toBeNull()

    await act(async () => button.click())
    expect(button.getAttribute("aria-expanded")).toBe("true")
    expect(document.querySelector('[role="tooltip"]')!.textContent).toBe("The repository to watch, as owner/name.")

    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })))
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
  })

  it("closes on a click outside it", async () => {
    await render(trigger)
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="About Repo"]')!.click())
    await act(async () => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })))

    expect(document.querySelector('[role="tooltip"]')).toBeNull()
  })

  it("is not drawn for a key with no description", async () => {
    await render(trigger)

    expect(host.querySelector('button[aria-label="About Bots"]')).toBeNull()
  })
})

describe("the retry form", () => {
  it("switches a retry on with every failure kind this node type has", async () => {
    await render(script)
    await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Retry enabled"]')!.click())

    expect(updateNode).toHaveBeenCalledWith("s", { retry: { maxAttempts: 3, intervalSec: 5, backoffRate: 2, maxDelaySec: 300, on: ["script"] } })
  })

  it("writes a changed number, and holds back one the schema refuses", async () => {
    await render({ ...script, retry: { maxAttempts: 3, intervalSec: 5, backoffRate: 2, maxDelaySec: 300, on: ["script"] } } as FlowNode)
    const attempts = host.querySelector<HTMLInputElement>("#field-retry")!

    await type(attempts, "5")
    expect(updateNode).toHaveBeenLastCalledWith("s", { retry: { maxAttempts: 5, intervalSec: 5, backoffRate: 2, maxDelaySec: 300, on: ["script"] } })

    updateNode.mockReset()
    await type(attempts, "0")
    expect(updateNode).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("maxAttempts")
  })

  it("switches a retry off by removing it", async () => {
    await render({ ...script, retry: { maxAttempts: 3, intervalSec: 5, backoffRate: 2, maxDelaySec: 300, on: ["script"] } } as FlowNode)
    await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Retry enabled"]')!.click())

    expect(updateNode).toHaveBeenCalledWith("s", { retry: undefined })
  })
})

describe("placeholders", () => {
  const cron: FlowNode = { id: "c", type: "trigger", label: "C", x: 0, y: 0, join: "any", source: "cron", config: {} }

  it("shows the schema's example in an empty field, and saves nothing for it", async () => {
    await render(cron)
    const input = host.querySelector<HTMLInputElement>("#field-cron")!

    expect(input.value).toBe("")
    expect(input.placeholder).toBe("0 12 * * *")
    expect(updateNode).not.toHaveBeenCalled()
  })

  it("shows a default as the placeholder where there is one", async () => {
    await render({ ...script, timeoutSec: undefined } as unknown as FlowNode)

    expect(host.querySelector<HTMLInputElement>("#field-timeoutSec")!.placeholder).toBe("600")
  })

  it("shows an adapter key's example from its JSON Schema", async () => {
    await render(trigger)

    expect(host.querySelector<HTMLInputElement>("#field-config-repo")!.placeholder).toBe("acme/widgets")
  })

  it("renders the help's code in the popover as code, {{…}} and all", async () => {
    await render(cron)
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="About Cron"]')!.click())
    const codes = [...document.querySelectorAll('[role="tooltip"] code')].map(c => c.textContent)

    expect(codes).toContain("0 12 * * *")
    expect(document.querySelector('[role="tooltip"]')!.textContent).not.toContain("`")
  })
})

describe("an agent node's provider", () => {
  const agent = (over: Partial<FlowNode> = {}) => ({
    id: "a", type: "agent", label: "A", x: 0, y: 0, join: "any", prompt: "go", skills: [], tools: ["Read"], output: {}, maxTurns: 60, budgetUsd: 2, session: "fresh", ...over,
  }) as FlowNode

  it("is picked from a list with each provider's icon, Claude when none is set", async () => {
    await render(agent())
    await act(async () => host.querySelector<HTMLElement>("#field-provider")!.click())

    expect([...host.querySelectorAll<HTMLElement>("[role=option]")].map(o => o.dataset.value)).toEqual(["", "claude", "chatgpt"])
    expect(host.querySelectorAll("[role=option] svg")).toHaveLength(2)
  })

  it("suggests the models of the provider the node runs on", async () => {
    await render(agent())
    expect(options(select("field-model"))).toContain("claude-sonnet-5-5")

    await render(agent({ provider: "chatgpt" } as Partial<FlowNode>))
    expect(options(select("field-model"))).toContain("gpt-6.2-sol")
    expect(options(select("field-model"))).not.toContain("claude-sonnet-5-5")
  })
})

describe("a script or gate Node's cache", () => {
  it("is a toggle: on sets cache to \"tree\", off removes it", async () => {
    await render(script)
    const toggle = host.querySelector<HTMLInputElement>("#field-cache")!
    expect(toggle.type).toBe("checkbox")
    expect(toggle.checked).toBe(false)

    await act(async () => toggle.click())
    expect(updateNode).toHaveBeenLastCalledWith("s", { cache: "tree" })

    await render({ ...script, cache: "tree" } as FlowNode)
    expect(host.querySelector<HTMLInputElement>("#field-cache")!.checked).toBe(true)
    await act(async () => host.querySelector<HTMLInputElement>("#field-cache")!.click())
    expect(updateNode).toHaveBeenLastCalledWith("s", { cache: undefined })
  })
})
