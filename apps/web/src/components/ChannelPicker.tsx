import type { Flow, HumanChannel } from "@fl0/graph"
import { useCatalog } from "../lib/catalog.ts"
import { channelTypes, toggleChannel, useChannels } from "../lib/channels.ts"
import { placeholderOfKey } from "../lib/adapterForm.ts"
import { channelConfigField } from "../lib/schemaForm.ts"
import { FieldEditor } from "./FieldEditor.tsx"
import { FieldLegend } from "./FieldLegend.tsx"

type Props = { flow: Flow; nodeId: string; channels: HumanChannel[]; onChange(next: HumanChannel[]): void; issues?: string[]; description?: string }

type ConfigSchema = { properties?: Record<string, { description?: unknown; examples?: unknown; default?: unknown }>; required?: string[] }

// A tick box per channel type the server knows; a ticked channel shows its config fields, which take {{...}} templates.
export function ChannelPicker({ flow, nodeId, channels, onChange, issues = [], description }: Props) {
  const catalog = useChannels()
  const outputs = useCatalog()
  const setConfig = (type: string, key: string, value: unknown) =>
    onChange(channels.map(c => {
      if (c.type !== type) return c
      const { [key]: _, ...rest } = c

      return (value === undefined || value === "" ? rest : { ...rest, [key]: String(value) }) as HumanChannel
    }))

  return (
    <fieldset className="fieldset">
      <FieldLegend label="Channels" description={description} />
      <ul className="flex flex-col gap-1" aria-label="Channels">
        {channelTypes(catalog, channels).map(type => {
          const channel = channels.find(c => c.type === type)
          const schema = (catalog?.[type] ?? {}) as ConfigSchema
          const id = `channel-${type}`

          return (
            <li key={type} className="rounded-box p-1 hover:bg-base-300">
              <span className="flex items-center gap-2">
                <input id={id} type="checkbox" className="checkbox checkbox-sm checkbox-primary" checked={!!channel} disabled={!!channel && channels.length === 1} onChange={e => onChange(toggleChannel(channels, type, e.target.checked))} />
                <label htmlFor={id} className="cursor-pointer font-mono text-sm">{type}</label>
                {catalog && !(type in catalog) && <span className="badge badge-sm badge-error">unknown</span>}
              </span>
              {channel && Object.keys(schema.properties ?? {}).map(key => (
                <FieldEditor
                  key={key}
                  field={channelConfigField(key, !schema.required?.includes(key), descriptionAt(schema, key), placeholderOfKey(schema.properties?.[key]))}
                  value={channel[key]}
                  onCommit={value => setConfig(type, key, value)}
                  templates={{ flow, nodeId, catalog: outputs }}
                />
              ))}
            </li>
          )
        })}
      </ul>
      {issues.map(m => <p key={m} className="label whitespace-normal text-error" role="alert">{m}</p>)}
    </fieldset>
  )
}

function descriptionAt(schema: ConfigSchema, key: string): string | undefined {
  const text = schema.properties?.[key]?.description

  return typeof text === "string" ? text : undefined
}
