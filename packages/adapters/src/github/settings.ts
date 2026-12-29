import { z } from "zod"
import { defineSettings, setting } from "../settings.ts"

// What the GitHub adapter reads, under `adapters.github` in fl0.yaml.
export interface GithubSettings {
  repo?: string
  account?: string
  signCommits?: "off" | "github"
  app?: { id?: string | number; keyFile?: string; installation?: string | number }
}

export const githubSettings = defineSettings({
  id: "github",
  name: "GitHub",
  settings: [
    setting({
      key: "repo",
      label: "Repo",
      hint: "owner/name",
      env: "FL0_GITHUB_REPO",
      description: "The GitHub repo fl0 works on, as owner/name. Left out, the origin remote of the folder fl0 runs in.",
      example: "acme/widgets",
      schema: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "is not owner/name"),
    }),
    setting({
      key: "app.id",
      label: "App id",
      hint: "At the top of the App's settings page on GitHub",
      env: "FL0_GITHUB_APP_ID",
      description: "The GitHub App's id, from its settings page. With app.keyFile, fl0 commits, pushes and comments as the App's bot.",
      example: "123456",
      schema: z.string().regex(/^\d+$/, "is not a number"),
      with: ["app.keyFile"],
    }),
    setting({
      key: "app.keyFile",
      label: "Key file",
      hint: "The .pem from the App's settings page, kept outside the repo",
      env: "FL0_GITHUB_APP_KEY",
      description: "The path of the GitHub App's private key, the .pem downloaded from its settings page. Keep the file outside the repo.",
      example: "~/keys/app.pem",
      with: ["app.id"],
    }),
    setting({
      key: "app.installation",
      label: "Installation id",
      hint: "Empty looks it up from the repo",
      env: "FL0_GITHUB_APP_INSTALLATION",
      description: "The App's installation id, the number at the end of its installation URL. Left out, it is looked up from the repo.",
      example: "7654321",
      schema: z.string().regex(/^\d+$/, "is not an installation id"),
    }),
    setting({
      key: "account",
      label: "Account",
      offered: false,
      env: "FL0_GITHUB_ACCOUNT",
      description: "Without an App, a gh login to act as when it isn't gh's active one. It can't commit or push as fl0.",
      example: "build-bot",
    }),
    setting({
      key: "signCommits",
      label: "Signed commits",
      hint: "github has GitHub sign them as the App; off pushes them as they are",
      env: "FL0_GITHUB_SIGN_COMMITS",
      description: "How a push gets commits to GitHub: `github` has GitHub make and sign them as the App, `off` pushes them as git made them.",
      example: "github",
      schema: z.enum(["off", "github"], "is not off or github"),
      default: "off",
    }),
  ],
  guide: {
    summary: "fl0 acts on GitHub as its own GitHub App, so its commits, pull requests and comments are the App's bot's, not a person's.",
    steps: [
      { do: "Install gh, GitHub's CLI: fl0 runs it for every call." },
      {
        do: "Create a GitHub App (Settings → Developer settings → GitHub Apps → New GitHub App). Give it Contents, Pull requests, Issues and Checks: read and write; Metadata: read. No webhook is needed. Its id is at the top of its settings page.",
        gives: ["app.id"],
      },
      { do: "On the App's settings page, generate a private key and save the .pem somewhere outside the repo.", gives: ["app.keyFile"] },
      { do: "Install the App on the repo fl0 works on (the App's page → Install App). The number at the end of the installation's URL is its id; it can be left out.", gives: ["repo", "app.installation"] },
      { do: "Set signCommits to github to have GitHub sign the App's commits, if the repo requires signed commits.", gives: ["signCommits"] },
    ],
  },
})
