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

## runs-and-logs: FL0-214 (FL0-216 to FL0-219)

`runs-and-logs/index.html` is the whole design report. **Build design A** with variations 1, 3, 4, 5 and 6, and "Compare in A". B and C are kept for the record; don't build them.

- `runs-and-logs/01-run-logs-tab.png`: FL0-216, a picked Run: header line (status, Flow, subject, time, spend meter, Retry) and the Logs tab: one row per Node, the failing Node opened in place. No Run panel.
- `runs-and-logs/02-run-flow-tab.png`: FL0-216, FL0-217, the Flow tab: the Run canvas full width; clicking a Node opens its Logs row.
- `runs-and-logs/03-compare-logs-tab.png`: FL0-219, two Runs ticked A and B: header with both and the version warning; Logs tab as Node · A · B · Δ, an opened row with both outputs and B diffed against A.
- `runs-and-logs/04-compare-flow-tab.png`: FL0-219, Compare's Flow tab: the two canvases one above the other.

## node-attempt: FL0-215 (FL0-220 to FL0-224)

`node-attempt/index.html` is the whole design report, including what each part holds per Node type. **Build layout i · Tabs.** Layouts ii and iii are kept for the record; don't build them.

- `node-attempt/01-process.png`: FL0-222, a failed agent Node's row opened on Process: attempt chips, Input · Process · Output, filter chips, tool calls with results and durations, the blocked call in the error colour, the token footer.
- `node-attempt/02-input.png`: FL0-220, FL0-222, the Input part: settings, masked env names, the prompt as sent with filled-in values tinted.
- `node-attempt/03-output.png`: FL0-222, the Output part of a failure: port and next Node, why, cause and retry policy, structured output.
- `node-attempt/04-command-process.png`: FL0-222, a Command Node's Process: stdout lines with times, folded test output, exit code.
- `node-attempt/05-attempt-diff.png`: FL0-223, attempt 3's Input with Δ vs attempt 2: the feedback added to the prompt.

## retry-loops: FL0-231

Designs for FL0-231's investigation, option A: a loop's limit is one of a Run's limits. They sit on FL0-165's Retry form and FL0-164's Run limits. The investigation may change them; the tickets it splits off say which screens to build.

- `retry-loops/01-out-of-tries.png`: a Run that ended out of tries: the loop's edge reads 2 / 2, and the Run panel names the loop that ran out and lists each loop's count.
- `retry-loops/02-retry-form-loops.png`: the Retry form after out of tries: From defaults to the top of the loop; each loop back to From is listed with its count, a new max and +1.
- `retry-loops/03-retry-same-path.png`: a retry from where the loop ran out with no more rounds would end the same way: the form says so, holds Retry back, and offers "+1 round, from Build".
- `retry-loops/04-after-retry.png`: after the retry: the loop reads 2 / 3 with a "this Run" badge, the Flow's value and who raised it.
- `retry-loops/05-edge-condition.png`: in the editor, a loop's condition reads `edges.<id>.left`, and the Inspector says what the migration rewrote.

## question-dock: FL0-245

Questions a Run is waiting on, as a dock of windows at the bottom right, over the editor. Each question is a chip, an open window or maximised, and several can be open at once.

- `question-dock/01-minimised.png`: one chip per question: ✋, the Node's label, Flow · ticket, time left (red when close).
- `question-dock/02-open.png`: a chip opened as a window above the dock: header with − minimise and ⤢ maximise; the kit's `Question` with its choices and "Something else…"; "Open the Run ↗". The other questions stay chips beside it.
- `question-dock/03-maximised.png`: the window centred over a dimmed page: the ticket's key and title, "also asked on Slack", what led to the question as a `Message`, the choices, and a `PromptInput` for an answer in the person's own words. ⤡ restores it to a window.

## stacked-prs: FL0-233

A ticket whose one open blocker is In Review with a ready PR is built on that PR's branch, and its PR targets it. `stacked-prs/index.html` holds the screens; the decisions are in `docs/research/stacked-prs.md`.

- `stacked-prs/01-stacked-run-header.png`: a stacked Run's header with `⤴ on PROJ-15 #1`, its key linking to the base Run and `#1` to the base PR; on hover, the base PR, base Run, the branch and SHA it was built on, and where this PR points.
- `stacked-prs/02-queue-stacks-on.png`: the queue's Up next: a ticket that will stack is ready, with `⤴ stacks on PROJ-15` instead of 🔒, next to 🔒 rows still blocked (one by a ticket with no PR, one by a ticket that is itself stacked).
- `stacked-prs/03-runs-list-stack.png`: the Runs list in Stacks view: a base's Runs with those stacked on it nested under a `⤴ Stack · PROJ-15` heading, each stacked Run badged `⤴ on PROJ-15 #1`; a merged stack folded; Flat lists Runs by time, still badged.
- `stacked-prs/04-base-merged.png`: after the base merges: the badge reads `⤴ was on PROJ-15 #1 · now → main`, and a note says PR #2 was pointed at main and main merged in.
- `stacked-prs/05-restack-conflict.png`: main doesn't merge in cleanly: nothing pushed, the ticket back in Todo with the conflicting files as a finding.
- `stacked-prs/06-base-closed.png`: the base closed without merging: the badge reads `· closed`, PR #2 back to draft and the ticket Blocked.

## log-attempts

Every attempt of a Node keeps its times in a Run's Logs. Five designs of the same Run; `log-attempts/index.html` switches between them, folds and opens, and plays a new pass and a retried Run. **B · By round was chosen and is built** (`RunRows.tsx`, `rounds.ts`), with these changes: a loop's heading names its three longest Nodes and keeps the rest behind `+17`, as Ticket to PR's loop has about 20, and its arrow points down while any pass shows. The child Run inside a Subflow's attempt is left to FL0-285.

In all of them `⟳ 2` is a loop's second pass and `⟳ ×3` a count of passes, amber `↳ try 2` is a retry inside a pass, `⌛ 10s` the wait before it, `↺ sam` a person's retry of the Run, and `Σ` a total over attempts. An opened attempt is the Node panel (`node-attempt`) without its name and attempt chips, as the row already says both.

- `log-attempts/a-by-node-1-folded.png`, `a-by-node-2-open.png`: A, collapsible: one row per Node with its totals, its attempts folded under it.
- `log-attempts/a-by-node-3-attempt.png`: A, one attempt opened under its row.
- `log-attempts/a-by-node-4-new-pass.png`: A, a fourth pass starts: Build, further up the list, runs again.
- `log-attempts/b-by-round-1-on-arrival.png`: B, collapsible: rows in the order they ran, a loop as a box of passes, earlier ones folded and the live one open; the box's heading totals each Node.
- `log-attempts/b-by-round-2-folded.png`, `b-by-round-3-open.png`: B, every pass folded, then every pass and retry open.
- `log-attempts/b-by-round-4-attempt.png`, `b-by-round-5-child-run.png`: B, an agent's second try opened; a Subflow Node's attempt opened to its child Run, with Open Run.
- `log-attempts/b-by-round-6-node-total.png`: B, a Node's total clicked: its attempts stay lit in every pass.
- `log-attempts/b-by-round-7-new-pass.png`: B, a fourth pass starts: pass 3 folds and pass 4 opens last. A pass opened by hand stays open.
- `log-attempts/b-by-round-8-retried-run.png`: B, sam retries the failed Run from Code review: the failed attempt stays, and the new one is marked.
- `log-attempts/b-by-round-9-narrow.png`: B at 400 wide: folded, on arrival, and an attempt opened. Exit and Note are left to the opened attempt.
- `log-attempts/c-strip-1.png`, `c-strip-2-attempt.png`, `c-strip-3-new-pass.png`: C, a tile per attempt on the Node's row, a loop's passes lined up as columns; a tile opened; a new pass adds a column.
- `log-attempts/d-timeline-1.png`, `d-timeline-2-attempt.png`, `d-timeline-3-new-pass.png`: D, attempts as bars on the Run's clock, passes as bands, retry waits hatched; a bar opened; a new pass starts a band.
- `log-attempts/e-in-order-1.png`, `e-in-order-2-attempt.png`, `e-in-order-3-node-total.png`, `e-in-order-4-new-pass.png`: E, one row per attempt in the order they ran, passes marked in the gutter; an attempt opened; `2/4` clicked for that Node's total; a new pass lands at the bottom.
