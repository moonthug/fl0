# Canvas designs

One folder per canvas feature. Each holds `index.html`, a self-contained mock-up (open it in a browser; no network), and one PNG per screen at 1440×900, taken from it.

**A Run that builds one of these tickets must match its screens: layout, components and wording, unless the ticket says otherwise.** Read the PNGs before building; your PR's screenshots should look like them.

The examples are made up (`PROJ-12`, `acme/widgets`, `build-bot`, `sam`); use generic names like these in code and tests too.

## run-limits: FL0-164

- `run-limits/01-run-panel-spend.png`: FL0-164, the Run panel's spend meter at the top, under its limit.
- `run-limits/02-run-panel-near-limit.png`: FL0-164, the meter in the error colour from 90%.
- `run-limits/03-run-panel-overridden.png`: FL0-164, a limit raised for this Run: "this Run" badge, the Flow's own value marked on the bar, who changed it and when.
- `run-limits/04-limit-form.png`: FL0-164, the Limit form open, refusing a value below what is spent.
- `run-limits/05-node-limits.png`: FL0-164, a Node's budget and attempts in the Inspector's Run tab, the Flow's values struck through, "Apply to this Run", and the pending state while the watcher applies it.
- `run-limits/06-runs-list-meters.png`: FL0-164, Runs list rows with spent / limit and a thin meter; a finished Run shows the meter with no editing.

## retry-and-start: FL0-165

- `retry-and-start/01-retry-button.png`: FL0-165, ↻ Retry on Runs that failed, are stuck or were stopped, in the Runs list and the Run panel.
- `retry-and-start/02-retry-form.png`: FL0-165, the Retry form filled in: From Node, Run budget, attempts, what it keeps, and the line saying the failure path already acted.
- `retry-and-start/03-retry-budget-stop.png`: FL0-165, a Run that stopped on its budget: the budget is required and Retry is disabled until it is above what was spent.
- `retry-and-start/04-retry-refused.png`: FL0-165, a refusal from the server shown in the form in its own words.
- `retry-and-start/05-after-retry.png`: FL0-165, after Retry: the Run running again, its earlier Nodes still finished.
- `retry-and-start/06-start-run-button.png`: FL0-165, ▶ Start Run on a Flow in the editor, saying on hover why it can't start.
- `retry-and-start/07-start-run-form.png`: FL0-165, the Start Run form: trigger data as key and value fields, and the three optional limits.

## flow-versions: FL0-178, FL0-179, FL0-180

- `flow-versions/01-versions-tab.png`: FL0-178 (list, summary, change table), FL0-179 (each version's outcome bar and median cost), FL0-180 (Open as draft and Save as new Flow buttons).
- `flow-versions/02-compare-canvas.png`: FL0-178, compare on canvas: added ＋, changed ～, removed －, a changed Node's fields in the side panel; FL0-179, the outcomes strip and where Runs ended at that Node.
- `flow-versions/03-side-by-side.png`: FL0-178, side by side: two read-only canvases, pan and zoom linked.
- `flow-versions/04-text-diff.png`: FL0-178, a prompt as a text diff, split (or unified), with line numbers and changed words highlighted.
- `flow-versions/05-outcomes.png`: FL0-179, outcomes per version: bars, median cost, PRs merged, where failed Runs ended, ≡ versions merged behind a toggle, counts below 5 Runs, the "evidence, not proof" tooltip.
- `flow-versions/06-open-as-draft.png`: FL0-180, an old version opened as a draft, badged "restored from v12" until saved; Save makes the next version.
- `flow-versions/07-save-as-new-flow.png`: FL0-180, Save as new Flow: the new id, and the triggers it makes manual.

## logs: FL0-170

- `logs/01-logs-page.png`: FL0-170, the Logs page: grouped by Run, newest first, filters, live, watcher lines, quiet cron Runs as one line.
- `logs/02-failed-node-output.png`: FL0-170, a failed Node opened to its output (an agent's last message; a script's stdout and stderr, cut with "show all"), live paused, filters in the URL.
- `logs/03-watcher-lines.png`: FL0-170, watcher lines that belong to no Run: tickets the queue skipped and why, a Run that could not start, a trigger that failed to poll.
- `logs/04-run-logs-link.png`: FL0-170, the Logs links from a Run: the Runs list, the Run panel, and a failed Node's "Open in Logs".

## compare-runs: FL0-186

- `compare-runs/01-runs-pick-two.png`: FL0-186, the Runs page with two Runs ticked and Compare.
- `compare-runs/02-compare-view.png`: FL0-186, the compare view: two Run canvases each lighting its path, the per-Node table with Δ, and the badge when the versions differ.
- `compare-runs/03-node-outputs.png`: FL0-186, a row opened: that Node's output for both Runs side by side, with a line diff.

## flows-page: FL0-191, FL0-195, FL0-196

`flows-page/index.html` is the whole design report: the mock-up, the stats worth showing, the decisions and the build plan. Its numbers are examples.

- `flows-page/01-flows-list.png`: FL0-195, the Flows page: on/off switch, trigger chip, Runs per day, success bar, median time and average cost per Flow; the picked Flow's panel with its six figures, how Runs end, and the version table.
- `flows-page/02-healthy-flow.png`: FL0-195, a Flow that mostly succeeds: no change arrows between versions with fewer than 5 Runs.
- `flows-page/03-switched-off.png`: FL0-193, FL0-195, a Flow switched off: its row dimmed, "off" in its panel, its stats still shown. Also where the money goes, and why Runs don't succeed.
- `flows-page/04-never-run.png`: FL0-195, a Flow that has never run: "Never run" and Start Run.
- `flows-page/05-narrow.png`: FL0-195, at 400 wide: the panel below the list, the table scrolling inside its box.
