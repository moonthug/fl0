import { answer, CheckProblem, type CheckResult, resolveSettings, secretValues, settingsProblem, step } from "../settings.ts"
import { GithubApp } from "./app.ts"
import { GithubClient, type GithubOptions } from "./client.ts"
import { execaGh, GH_MISSING, ghMissing } from "./gh.ts"
import { githubSettings } from "./settings.ts"

const FIX_REPO = "Set adapters.github.repo in fl0.yaml (or FL0_GITHUB_REPO) to the repo as owner/name, such as acme/widgets."
const FIX_KEY = "Set app.id to the GitHub App's id and app.keyFile to the path of the .pem generated on its settings page (or FL0_GITHUB_APP_ID and FL0_GITHUB_APP_KEY)."
const FIX_REFUSED = "GitHub refused the App's key: check app.id is the id of the App whose key app.keyFile is, or generate a new key on the App's settings page."
const FIX_GH = "Install gh, GitHub's CLI (https://cli.github.com), and make sure it is on PATH."

// Connects to GitHub with the settings and says who fl0 acts as there, and on which repo.
export function checkGithub(options: GithubOptions = {}): Promise<CheckResult> {
  const resolved = resolveSettings(githubSettings, options.settings, options.env ?? process.env)
  const vars = resolved.env
  const gh = options.gh ?? execaGh

  // Tokens the check is handed on the way, by the App or gh, are hidden as well as the declared secrets.
  const tokens: string[] = []

  return answer(() => [...secretValues(githubSettings, resolved), ...tokens], async () => {
    const problem = settingsProblem(githubSettings, resolved)
    if (problem) throw problem

    const repo = options.repo ?? vars.FL0_GITHUB_REPO ?? (await new GithubClient(options).originRepo())
    if (!repo) throw new CheckProblem("github: no repo to work on, and the folder's origin isn't on GitHub", FIX_REPO)

    // As connect does: an App passed in wins, and null turns the App off.
    const app = options.app === undefined ? await step(FIX_KEY, () => GithubApp.fromEnv(vars, { fetch: options.fetch })) : (options.app ?? undefined)
    let who: string
    let env: Record<string, string> = {}
    if (app) {
      const { name } = await step(FIX_REFUSED, () => app.identity())
      const token = await step(`Install the GitHub App on ${repo}: https://github.com/apps/${name.replace(/\[bot\]$/, "")}/installations/new`, () => app.token(repo))
      tokens.push(token)
      who = `the GitHub App ${name} (app ${app.appId})`
      env = { GH_TOKEN: token }
    } else {
      const account = options.account ?? vars.FL0_GITHUB_ACCOUNT
      const login = await gh(account ? ["auth", "token", "--hostname", "github.com", "--user", account] : ["api", "user", "--jq", ".login"])
      if (ghMissing(login)) throw new CheckProblem(GH_MISSING, FIX_GH)
      if (login.exitCode !== 0) {
        throw account
          ? new CheckProblem(`github: gh has no login for account ${account}`, `Run gh auth login as ${account}, or set up the GitHub App instead.`)
          : new CheckProblem("github: no GitHub App is set and gh has no login", `${FIX_KEY} Or run gh auth login.`)
      }
      who = `the gh login ${account ?? login.stdout.trim()}, not a GitHub App, so fl0 can't commit or push as itself`
      if (account) {
        tokens.push(login.stdout.trim())
        env = { GH_TOKEN: login.stdout.trim() }
      }
    }

    const view = await gh(["repo", "view", repo, "--json", "nameWithOwner"], env)
    if (ghMissing(view)) throw new CheckProblem(GH_MISSING, FIX_GH)
    if (view.exitCode !== 0) {
      throw new CheckProblem(`github: can't see ${repo}: ${(view.stderr || view.stdout).trim().slice(-300)}`, `Check repo is right, and that ${app ? "the App is installed on it" : "the login can see it"}.`)
    }

    return `Acts on GitHub as ${who}, on ${repo}.`
  })
}
