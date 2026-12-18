import { Fl0Config } from "./config.ts"
import { ConfigError } from "./errors.ts"

// Where fl0 was started: pnpm rewrites INIT_CWD under --dir, so the release launcher and `fl0 up` pass FL0_CWD.
export const startedIn = process.env.FL0_CWD ?? process.env.INIT_CWD ?? process.cwd()

// Imported first by every entry point, since paths.ts and the adapters read process.env as they load.
export const config = load()

function load(): Fl0Config {
  try {
    const loaded = Fl0Config.load({ cwd: startedIn })
    loaded.apply()

    return loaded
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err

    console.log(err.message)
    process.exit(1)
  }
}
