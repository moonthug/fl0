import type { AdapterSettings } from "./settings.ts"
import { githubSettings } from "./github/settings.ts"
import { itsaplanSettings } from "./itsaplan/settings.ts"
import { rocketchatSettings } from "./rocketchat/settings.ts"

// Every built-in adapter's settings by id, for the config loader and `fl0 init`, without creating an adapter.
export const adapterSettings: Record<string, AdapterSettings> = {
  [githubSettings.id]: githubSettings,
  [itsaplanSettings.id]: itsaplanSettings,
  [rocketchatSettings.id]: rocketchatSettings,
}
