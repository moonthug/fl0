import { Fl0Config } from "./config.ts"
import { ConfigError } from "./errors.ts"
import { ignoreLocalFiles } from "./gitignore.ts"

// Where fl0 was started: pnpm rewrites INIT_CWD under --dir, so the release launcher and `fl0 up` pass FL0_CWD.
export const startedIn = process.env.FL0_CWD ?? process.env.INIT_CWD ?? process.cwd()

// The environment as the shell gave it, before fl0.yaml and .fl0/.env are applied: fl0 init offers its FL0_* values.
export const shellEnv: NodeJS.ProcessEnv = { ...process.env }

// fl0 init sets a folder up, so its fl0.yaml may be missing, partial or one the loader refuses; init reads it itself.
const initing = process.argv[2] === "init"

// Imported first by every entry point, since paths.ts and the adapters read process.env as they load.
export const config = load()

function load(): Fl0Config {
  if (initing) return Fl0Config.none()
  try {
    const loaded = Fl0Config.load({ cwd: startedIn })
    // Before anything writes to .fl0, so a new folder's .env and database are never git's.
    if (loaded.folder) ignoreLocalFiles(loaded.folder)
    loaded.apply()

    return loaded
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err

    console.log(err.message)
    process.exit(1)
  }
}
